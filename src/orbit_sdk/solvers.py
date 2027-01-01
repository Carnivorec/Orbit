"""共享验证与过盾积木库：Turnstile、阿里云拼图滑块、OCR、TOTP 与 115 多端防互踢扫码。"""

from __future__ import annotations

import base64
import gc
import io
import math
import random
import re
import time
from typing import Any
from urllib.parse import urlsplit

import httpx

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36"
)


def _decode_data_uri(src: str) -> bytes | None:
    if not src.startswith("data:"):
        return None
    header, _, encoded = src.partition(",")
    if not encoded:
        return None
    if ";base64" in header:
        return base64.b64decode(encoded)
    return encoded.encode("utf-8")


def _find_aliyun_gap_x(bg_bytes: bytes, piece_bytes: bytes, bg_disp_w: float) -> tuple[float, float]:
    """基于 Alpha 轮廓梯度与背景边缘相关的阿里云拼图缺口定位。"""
    import cv2
    import numpy as np
    from PIL import Image

    bg_rgba = np.array(Image.open(io.BytesIO(bg_bytes)).convert("RGBA"))
    pc_rgba = np.array(Image.open(io.BytesIO(piece_bytes)).convert("RGBA"))
    bg_h, bg_w = bg_rgba.shape[:2]
    pc_h, pc_w = pc_rgba.shape[:2]

    if pc_h != bg_h:
        scale = bg_h / pc_h
        pc_rgba = cv2.resize(pc_rgba, (int(round(pc_w * scale)), bg_h), interpolation=cv2.INTER_AREA)
        pc_h, pc_w = pc_rgba.shape[:2]

    alpha = pc_rgba[:, :, 3]
    ys, xs = np.where(alpha > 128)
    if len(ys) == 0 or len(xs) == 0:
        raise RuntimeError("无法提取拼图块有效轮廓区域")
    y0, y1 = int(ys.min()), int(ys.max()) + 1
    x0, x1 = int(xs.min()), int(xs.max()) + 1

    mask = (alpha[y0:y1, x0:x1] > 128).astype(np.uint8) * 255
    kernel = np.ones((3, 3), np.uint8)
    border = cv2.subtract(cv2.dilate(mask, kernel, iterations=1), cv2.erode(mask, kernel, iterations=1))
    border_f = cv2.GaussianBlur(border.astype(np.float32), (3, 3), 0)

    bg_gray = cv2.cvtColor(bg_rgba[:, :, :3], cv2.COLOR_RGB2GRAY)
    band = bg_gray[y0:y1, :]
    gx = cv2.Sobel(band, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(band, cv2.CV_32F, 0, 1, ksize=3)
    grad = cv2.magnitude(gx, gy)

    res = cv2.matchTemplate(grad, border_f, cv2.TM_CCOEFF_NORMED)
    scores = res[0].copy()
    min_x = max(int(pc_w * 0.55), 24)
    scores[:min_x] = -1e9
    best_x = int(np.argmax(scores))
    best_score = float(scores[best_x])
    left_nat = best_x - x0
    return left_nat * (bg_disp_w / bg_w), best_score


def _human_move_curve(page: Any, start_x: float, start_y: float, target_x: float, target_y: float) -> None:
    """拟人贝塞尔曲线鼠标移动并点击（适配 Cloudflare Turnstile）。"""
    bend_x = (start_x + target_x) / 2.0 + random.uniform(-32.0, 32.0)
    bend_y = (start_y + target_y) / 2.0 + random.uniform(-22.0, 22.0)
    steps = random.randint(16, 26)
    page.mouse.move(start_x, start_y)
    for i in range(1, steps + 1):
        t = i / steps
        eased = 1.0 - (1.0 - t) ** 3
        inv = 1.0 - eased
        x = inv * inv * start_x + 2 * inv * eased * bend_x + eased * eased * target_x
        y = inv * inv * start_y + 2 * inv * eased * bend_y + eased * eased * target_y
        page.mouse.move(x + random.uniform(-0.6, 0.6), y + random.uniform(-0.6, 0.6))
        time.sleep(random.uniform(0.01, 0.025))
    time.sleep(random.uniform(0.06, 0.14))
    page.mouse.click(target_x, target_y)


_CHALLENGE_STATE_JS = """() => {
    const titleRaw = (document.title || '').trim();
    const title = titleRaw.toLowerCase();
    const fullText = document.body?.innerText || '';
    const fullLen = fullText.length;
    const bodyTxt = fullText.slice(0, 1200);
    const bodyLow = bodyTxt.toLowerCase();

    const collectInputs = (root, depth = 0) => {
        if (!root || !root.querySelectorAll || depth > 5) return [];
        const found = Array.from(
            root.querySelectorAll('input[name="cf-turnstile-response"], input[id^="cf-chl-widget-"][id$="_response"]')
        );
        for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) {
                found.push(...collectInputs(el.shadowRoot, depth + 1));
            }
        }
        return found;
    };

    const inputs = collectInputs(document);
    const tokenLen = inputs.reduce((m, el) => Math.max(m, (el.value || '').trim().length), 0);

    const hasInterstitialDom = Boolean(
        document.querySelector('#challenge-running, #cf-challenge-running, #challenge-error-title, script[src*="orchestrate/chl_page"]') ||
        (typeof window._cf_chl_opt === 'object' && window._cf_chl_opt !== null)
    );
    const hasTurnstileDom = inputs.length > 0 || Boolean(
        document.querySelector(
            '#turnstile-wrapper, #cf-turnstile, .cf-turnstile, [data-sitekey]:not(.g-recaptcha):not(.h-captcha), script[src*="challenges.cloudflare.com/turnstile"], iframe[src*="challenges.cloudflare.com"]'
        )
    );
    const hasCfStructure = Boolean(
        document.querySelector('script[src*="/cdn-cgi/"], form[action*="/cdn-cgi/"], #cf-wrapper, #cf-error-details, .cf-error-overview, [id^="cf-chl-"]') ||
        typeof window.__CF$cv$params !== 'undefined'
    );

    const isChallengeTitle =
        title.startsWith('just a moment') ||
        title.startsWith('请稍候') ||
        title.startsWith('正在进行安全验证') ||
        title.startsWith('checking your browser') ||
        title.startsWith('verify you are human') ||
        title.startsWith('please wait');

    const hasChallengePhrase =
        bodyTxt.includes('正在进行安全验证') ||
        bodyTxt.includes('请验证您是真人') ||
        bodyLow.includes('verify you are human') ||
        bodyLow.includes('checking your browser') ||
        bodyLow.includes('enable javascript and cookies to continue') ||
        bodyLow.includes('please complete the captcha');

    // 防止论坛/PT 站长正文帖子标题碰巧包含提示词被误判为全屏盾
    const isChallengeBody = hasChallengePhrase && (hasInterstitialDom || hasTurnstileDom || hasCfStructure || fullLen < 1000);

    const hasCfBlockPageSignals = Boolean(
        document.querySelector('#cf-wrapper, #cf-error-details, .cf-error-overview') ||
        (fullLen < 4000 && bodyLow.includes('cloudflare') && (bodyLow.includes('ray id') || bodyLow.includes('performance & security by cloudflare'))) ||
        ((title.startsWith('access denied') || title.startsWith('attention required')) && bodyLow.includes('cloudflare'))
    );

    const isHardBlock =
        !hasInterstitialDom &&
        !hasTurnstileDom &&
        !isChallengeBody &&
        hasCfBlockPageSignals &&
        (
            bodyLow.includes('sorry, you have been blocked') ||
            bodyLow.includes('you have been blocked') ||
            bodyLow.includes('error 1020') ||
            bodyLow.includes('your ip address has been banned') ||
            bodyLow.includes('not authorized') ||
            title.startsWith('access denied') ||
            title.startsWith('attention required')
        );

    const isHiddenChain = (el) => {
        let cur = el;
        while (cur && cur.nodeType === 1) {
            const st = window.getComputedStyle ? window.getComputedStyle(cur) : null;
            if (st && (st.display === 'none' || st.visibility === 'hidden')) return true;
            cur = cur.parentElement;
        }
        return false;
    };

    const hasVisibleAnc = (el) => {
        if (!el || !el.parentElement || isHiddenChain(el.parentElement)) return false;
        let cur = el.parentElement;
        for (let i = 0; i < 5 && cur; i++) {
            const tag = (cur.tagName || '').toUpperCase();
            if (tag === 'BODY' || tag === 'HTML') break;
            if (cur.getBoundingClientRect && cur.getBoundingClientRect().width >= 180) return true;
            cur = cur.parentElement;
        }
        return false;
    };

    const hasActiveTurnstile =
        inputs.some((inp) => hasVisibleAnc(inp)) ||
        Array.from(
            document.querySelectorAll(
                '#turnstile-wrapper, #cf-turnstile, .cf-turnstile, [data-sitekey]:not(.g-recaptcha):not(.h-captcha), iframe[src*="challenges.cloudflare.com"]'
            )
        ).some((el) => !isHiddenChain(el) && el.getBoundingClientRect().width >= 180);

    const isChallenge = !isHardBlock && (isChallengeTitle || isChallengeBody || hasInterstitialDom);
    return { isChallenge, isHardBlock, hasTurnstileDom, hasActiveTurnstile, inputCount: inputs.length, tokenLen };
}"""

_TURNSTILE_BOX_JS = """(allowSizeScan) => {
    const settleRect = (el) => {
        try {
            const r0 = el.getBoundingClientRect();
            const vh = window.innerHeight || 860;
            if ((r0.top < 0 || r0.bottom > vh) && el.scrollIntoView) {
                el.scrollIntoView({ block: 'center', inline: 'nearest' });
            }
        } catch (e) {}
        return el.getBoundingClientRect();
    };

    const isTurnstileMount = (el) => {
        if (!el || !el.matches) return false;
        try {
            return el.matches('#turnstile-wrapper, #cf-turnstile, .cf-turnstile, [data-sitekey]:not(.g-recaptcha):not(.h-captcha)');
        } catch (e) {
            return false;
        }
    };

    const isUnsafeFormAncestor = (el) => {
        const tag = (el.tagName || '').toUpperCase();
        if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN' || tag === 'FORM') return true;
        if (el.querySelector && el.querySelector('h1, h2')) return true;
        if (el.querySelector && el.querySelector('input:not([type="hidden"]), button, select, textarea')) return true;
        if (((el.innerText || '').trim()).length >= 40) return true;
        return false;
    };

    const collectInputs = (root, depth = 0) => {
        if (!root || !root.querySelectorAll || depth > 5) return [];
        const found = Array.from(
            root.querySelectorAll('input[name="cf-turnstile-response"], input[id^="cf-chl-widget-"][id$="_response"]')
        );
        for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) {
                found.push(...collectInputs(el.shadowRoot, depth + 1));
            }
        }
        return found;
    };

    const inputs = collectInputs(document);

    // 策略 2a：Turnstile hidden input 外层有明确渲染高度的专属容器（严禁越级爬到含可见表单控件的 <form>）
    for (const inp of inputs) {
        let cur = inp.parentElement;
        for (let i = 0; i < 6 && cur; i++) {
            if (isUnsafeFormAncestor(cur)) break;
            const r = settleRect(cur);
            if (r.width >= 200 && r.width <= 500 && r.height >= 48 && r.height <= 130 && r.x >= 0 && r.y >= 0) {
                return { x: r.x, y: r.y, width: Math.min(r.width, 300), height: r.height, via: 'input-box' };
            }
            if (isTurnstileMount(cur) && r.width >= 200 && r.x >= 0 && r.y >= 0) {
                return { x: r.x, y: r.y, width: 300, height: 65, via: 'known-wrapper-zero' };
            }
            cur = cur.parentElement;
        }
    }

    // 策略 2b：全屏盾 / 内嵌 Closed Shadow Root 宽列或零高度专属宿主锚点（宿主左上角即 300x65 组件左上角）
    for (const inp of inputs) {
        let cur = inp.parentElement;
        for (let i = 0; i < 4 && cur; i++) {
            if (isUnsafeFormAncestor(cur)) break;
            const r = settleRect(cur);
            if (r.width > 500 && r.height >= 48 && r.height <= 130 && r.x >= 0 && r.y >= 20) {
                return { x: r.x, y: r.y, width: 300, height: r.height, via: 'shadow-host-row' };
            }
            if (r.width >= 200 && r.height >= 0 && r.height < 48 && r.x >= 0 && r.y >= 20) {
                return { x: r.x, y: r.y, width: 300, height: 65, via: 'shadow-host-zero' };
            }
            cur = cur.parentElement;
        }
    }

    // 策略 3：已知 Turnstile 挂载容器选择器（排除 reCAPTCHA / hCaptcha）
    for (const el of document.querySelectorAll('#turnstile-wrapper, #cf-turnstile, .cf-turnstile, [data-sitekey]:not(.g-recaptcha):not(.h-captcha)')) {
        const r = settleRect(el);
        if (r.width >= 200 && r.x >= 0 && r.y >= 20) {
            const h = (r.height >= 48 && r.height <= 130) ? r.height : 65;
            return { x: r.x, y: r.y, width: 300, height: h, via: 'known-wrapper' };
        }
    }

    // 策略 4：仅在确认处于全屏挑战页时才允许按典型 300x65 尺寸扫描，避免误碰业务登录页元素
    if (!allowSizeScan) return null;

    const scanTypicalBox = (root, depth = 0) => {
        if (!root || !root.querySelectorAll || depth > 5) return null;
        for (const el of root.querySelectorAll('div, iframe')) {
            if (el.closest && el.closest('header, footer, nav, .footer')) continue;
            if (el.querySelector && el.querySelector('input:not([type="hidden"]), button, select, textarea')) continue;
            const r = settleRect(el);
            if (r.width >= 240 && r.width <= 380 && r.height >= 52 && r.height <= 95 && r.top >= 40 && r.left >= 0) {
                if (((el.innerText || '').trim()).length < 80) {
                    return { x: r.x, y: r.y, width: r.width, height: r.height, via: 'size-scan' };
                }
            }
            if (el.shadowRoot) {
                const nested = scanTypicalBox(el.shadowRoot, depth + 1);
                if (nested) return nested;
            }
        }
        return null;
    };

    return scanTypicalBox(document);
}"""


class Solvers:
    """挂在 TaskContext.solvers 下的统一验证与过盾能力集。"""

    def __init__(self, logger: Any) -> None:
        self._log = logger

    def totp(self, secret: str) -> str:
        """生成 6 位 TOTP 动态验证码。"""
        import pyotp

        cleaned = re.sub(r"\s+", "", secret or "")
        if not cleaned:
            raise ValueError("TOTP 密钥为空")
        return pyotp.TOTP(cleaned).now()

    def ocr(self, img_bytes: bytes) -> str:
        """延迟加载 ddddocr 识别图形验证码，用完立即释放模型内存。"""
        import ddddocr

        ocr = ddddocr.DdddOcr(show_ad=False)
        try:
            text = str(ocr.classification(img_bytes) or "").strip()
            return text
        finally:
            del ocr
            gc.collect()

    @staticmethod
    def _get_cf_clearance(page: Any) -> str:
        try:
            url = page.url or ""
            if not url or url.startswith("about:"):
                return ""
            vals = sorted(
                {
                    str(ck["value"])
                    for ck in page.context.cookies([url])
                    if ck.get("name") == "cf_clearance" and ck.get("value")
                }
            )
            return "|".join(vals)
        except Exception:
            return ""

    @staticmethod
    def _clear_stale_cf_cookies(page: Any) -> bool:
        """进入全屏 CF 挑战页时清理已失效的旧 cf_clearance / __cf_ob，避免 CHIPS Partitioned 槽位分裂成双 Cookie。"""
        ctx = getattr(page, "context", None)
        clear_fn = getattr(ctx, "clear_cookies", None)
        if not callable(clear_fn):
            return False
        cleared = False
        for ck_name in ("cf_clearance", "__cf_ob"):
            try:
                clear_fn(name=ck_name)
                cleared = True
            except TypeError:
                return False
            except Exception:
                continue
        return cleared

    @staticmethod
    def _has_cf_frame(page: Any) -> bool:
        main_frame = getattr(page, "main_frame", None)
        for frame in getattr(page, "frames", []):
            if main_frame is not None and frame == main_frame:
                continue
            f_url = frame.url or ""
            host = urlsplit(f_url).hostname or ""
            if host == "challenges.cloudflare.com" or "/cdn-cgi/challenge-platform" in f_url:
                return True
        return False

    @staticmethod
    def _is_transient_nav_error(exc: Exception) -> bool:
        msg = str(exc).lower()
        return any(
            marker in msg
            for marker in (
                "execution context was destroyed",
                "cannot find context",
                "navigation",
                "frame was detached",
                "frame has been detached",
            )
        )

    @staticmethod
    def _probe_checkbox_icon(page: Any, box: dict[str, Any]) -> tuple[str, tuple[float, float] | None]:
        """对验证框左侧图标核心区做轻量截图检测：区分转圈加载中(busy)与未勾选复选框就绪(ready)并算出精确中心。"""
        if not hasattr(page, "screenshot"):
            return "no_clip", None
        try:
            import numpy as np
            from PIL import Image

            x0 = max(0, int(round(float(box["x"]))))
            y0 = max(0, int(round(float(box["y"]))))
            h = min(96, max(48, int(round(float(box["height"])))))
            raw = page.screenshot(clip={"x": x0, "y": y0, "width": 44, "height": h})
            if not raw:
                return "unknown", None
            im = np.array(Image.open(io.BytesIO(raw)).convert("RGB"))
            if im.ndim != 3 or im.shape[1] < 20 or im.shape[0] < 24:
                return "unknown", None
            # 兼容偶发 HiDPI (devicePixelRatio > 1) 截图尺寸按比例缩放并还原为 CSS 视口坐标
            scale_x = im.shape[1] / 44.0
            scale_y = im.shape[0] / float(h)
            mid_y = im.shape[0] // 2
            half_band = max(12, int(round(18 * scale_y)))
            y_start = max(0, mid_y - half_band)
            y_end = min(im.shape[0], mid_y + half_band)
            x_start = max(2, int(round(6 * scale_x)))
            x_end = min(im.shape[1], int(round(36 * scale_x)))
            icon = im[y_start:y_end, x_start:x_end, :]
            r = icon[:, :, 0].astype(int)
            g = icon[:, :, 1].astype(int)
            b = icon[:, :, 2].astype(int)
            colored = (np.maximum(np.maximum(r, g), b) - np.minimum(np.minimum(r, g), b)) > 35
            if int(colored.sum()) > int(round(14 * scale_x * scale_y)):
                return "busy", None
            gray_border = (~colored) & (r < 155) & (g < 155) & (b < 155)
            ys, xs = np.where(gray_border)
            if len(xs) >= int(round(32 * scale_x)):
                bw_css = (float(xs.max() - xs.min() + 1)) / scale_x
                bh_css = (float(ys.max() - ys.min() + 1)) / scale_y
                if 12.0 <= bw_css <= 30.0 and 12.0 <= bh_css <= 30.0:
                    cx = x0 + (float(x_start) + (float(xs.min()) + float(xs.max())) / 2.0) / scale_x
                    cy = y0 + (float(y_start) + (float(ys.min()) + float(ys.max())) / 2.0) / scale_y
                    return "ready", (cx, cy)
            return "unknown", None
        except Exception:
            return "unknown", None

    def turnstile(self, page: Any, *, timeout: float = 45.0) -> bool:
        """融合可见 iframe、封闭 Shadow 宿主锚点、图标区就绪门控、硬封禁快败与 cf_clearance 自愈。"""
        deadline = time.monotonic() + timeout
        start = time.monotonic()
        click_count = 0
        last_click_at: float | None = None
        busy_since: float | None = None
        click_cooldown = 7.0
        init_clearance = self._get_cf_clearance(page)
        fresh_clearance_at: float | None = None
        recovered = False
        cleared_stale_cf = False

        while time.monotonic() < deadline:
            try:
                state = page.evaluate(_CHALLENGE_STATE_JS)
            except Exception as exc:
                if self._is_transient_nav_error(exc):
                    time.sleep(0.5)
                    continue
                raise

            if state.get("isHardBlock"):
                self._log.warn("检测到 Cloudflare WAF 明确封禁页（非可解验证），提前终止等待")
                return False

            if state["isChallenge"] and not cleared_stale_cf and init_clearance:
                cleared_stale_cf = True
                if self._clear_stale_cf_cookies(page):
                    init_clearance = self._get_cf_clearance(page)
                    fresh_clearance_at = None
                    self._log.info("检测到全屏安全验证，已清理失效的旧 cf_clearance 避免新旧冲突")

            if state["tokenLen"] > 20 and not state["isChallenge"]:
                self._log.info(f"Turnstile 验证通过 (token_len={state['tokenLen']})")
                return True
            if not state["isChallenge"] and not state.get("hasActiveTurnstile") and (time.monotonic() - start) > 3.0:
                return True

            # 自愈：若已签发新 cf_clearance 但全屏挑战页卡住超过 6 秒未跳转，自动重刷一次完成放行
            if state["isChallenge"] and not recovered:
                cur_clearance = self._get_cf_clearance(page)
                if cur_clearance and cur_clearance != init_clearance:
                    if fresh_clearance_at is None:
                        fresh_clearance_at = time.monotonic()
                    elif (time.monotonic() - fresh_clearance_at) >= 6.0:
                        recovered = True
                        self._log.info("检测到新 cf_clearance 已落盘但页面仍停留验证页，执行刷新放行")
                        try:
                            page.reload(wait_until="domcontentloaded", timeout=15000)
                        except Exception:
                            pass
                        time.sleep(1.0)
                        continue
                else:
                    fresh_clearance_at = None

            # 无盾正常页面（含仅在 <head> 预加载 api.js 或 display:none 隐藏弹窗）在 3s 静默观察期内绝不找框或点击
            has_active_widget = bool(state["isChallenge"] or state.get("hasActiveTurnstile") or self._has_cf_frame(page))
            now = time.monotonic()
            elapsed = now - start
            cooldown_ok = last_click_at is None or (now - last_click_at) >= click_cooldown
            if has_active_widget and elapsed >= 1.8 and cooldown_ok and click_count < 6:
                ignore_busy = busy_since is not None and (now - busy_since) >= 9.0
                outcome = self._click_turnstile_once(
                    page,
                    allow_size_scan=bool(state["isChallenge"]),
                    allow_blind_fallback=(elapsed >= 6.5),
                    ignore_busy=ignore_busy,
                )
                if outcome == "busy":
                    if busy_since is None:
                        busy_since = now
                elif outcome:
                    busy_since = None
                    click_count += 1
                    last_click_at = time.monotonic()
                    self._log.info(f"已执行 Turnstile 第 {click_count} 次拟人点击 (via={outcome})")
                else:
                    busy_since = None
            time.sleep(0.6)
        return False

    def _click_turnstile_once(
        self,
        page: Any,
        *,
        allow_size_scan: bool = True,
        allow_blind_fallback: bool = True,
        ignore_busy: bool = False,
    ) -> str:
        vp = page.viewport_size or {"width": 1280, "height": 800}
        main_frame = getattr(page, "main_frame", None)
        # 策略 1：定位 challenges.cloudflare.com 可见 iframe
        best_box: dict[str, Any] | None = None
        best_area = 0.0
        for frame in page.frames:
            if main_frame is not None and frame == main_frame:
                continue
            f_url = frame.url or ""
            host = urlsplit(f_url).hostname or ""
            if host != "challenges.cloudflare.com" and "/cdn-cgi/challenge-platform" not in f_url:
                continue
            try:
                el = frame.frame_element()
                el.scroll_into_view_if_needed(timeout=1000)
                box = el.bounding_box()
            except Exception:
                continue
            if not box or box["width"] < 30 or box["height"] < 30:
                continue
            area = box["width"] * box["height"]
            if area > best_area:
                best_area = area
                best_box = {**box, "via": "cf-iframe"}

        # 策略 2~4：Turnstile input 容器 / Closed Shadow 零高度宿主锚点 / (全屏盾专属)典型尺寸扫描
        if best_box is None:
            try:
                best_box = page.evaluate(_TURNSTILE_BOX_JS, allow_size_scan)
            except Exception as exc:
                if self._is_transient_nav_error(exc):
                    return ""
                raise

        if not best_box:
            return ""

        icon_state, center = self._probe_checkbox_icon(page, best_box)
        if icon_state == "busy" and not ignore_busy:
            # 正在转绿色/橙色加载圈，暂缓点击（最多礼让 9s 防止彩色宿主底色死锁）
            return "busy"
        if icon_state == "ready" and center is not None:
            target_x = center[0] + random.uniform(-1.5, 1.5)
            target_y = center[1] + random.uniform(-1.5, 1.5)
            via_tag = f"{best_box.get('via') or 'box'}+icon"
        elif icon_state == "no_clip" or allow_blind_fallback or ignore_busy:
            # 深色/彩色主题等未能提取边框或无截图能力时，回退实测复选框中心偏移 (+21px, height/2)
            target_x = float(best_box["x"]) + 21.0 + random.uniform(-1.5, 1.5)
            target_y = float(best_box["y"]) + float(best_box["height"]) / 2.0 + random.uniform(-1.5, 1.5)
            via_tag = str(best_box.get("via") or "box")
        else:
            return ""

        start_x = min(vp["width"] - 20.0, target_x + random.uniform(90.0, 170.0))
        start_y = max(20.0, min(vp["height"] - 20.0, target_y + random.uniform(-80.0, 80.0)))
        _human_move_curve(page, start_x, start_y, target_x, target_y)
        return via_tag

    def aliyun_puzzle(
        self,
        context: Any,
        *,
        captcha_url: str = "https://captchaapi.115.com/?ac=ali_captcha&client=web&scene=login&captcha_channel=acc1",
        max_attempts: int = 8,
        time_budget: float | None = None,
    ) -> str:
        """在当前浏览器上下文中打开阿里云拼图页，闭环拖动获取 captchaVerifyParam。"""
        deadline = (time.monotonic() + time_budget) if time_budget else None
        for attempt in range(1, max_attempts + 1):
            if deadline is not None and (deadline - time.monotonic()) < 10.0:
                raise TimeoutError(f"阿里云拼图接近时间预算上限（已尝试 {attempt - 1} 次）")
            page = context.new_page()
            img_cache: dict[str, bytes] = {}

            def _on_resp(resp: Any, cache: dict[str, bytes] = img_cache) -> None:
                u = resp.url
                if "static-captcha.aliyuncs.com" in u and (u.endswith("back.png") or u.endswith("shadow.png")):
                    try:
                        cache[u] = resp.body()
                    except Exception:
                        pass

            page.on("response", _on_resp)
            page.add_init_script(
                """
                window.__captcha_result = null;
                window.onCaptchaVerified = function(result) {
                    window.__captcha_result = result;
                };
                """
            )
            try:
                page.goto(
                    captcha_url,
                    wait_until="domcontentloaded",
                    referer="https://115.com/storage/endorse/anniversary?giftView=daily",
                    timeout=20000,
                )
                # 必须清掉上次会话残留的 localStorage['captcha_result']，防止 0.2s 就读回过期老票据
                page.evaluate(
                    """() => {
                        window.__captcha_result = null;
                        try { localStorage.removeItem('captcha_result'); } catch (e) {}
                    }"""
                )
                page.wait_for_selector("#aliyunCaptcha-img", state="visible", timeout=12000)
                page.wait_for_selector("#aliyunCaptcha-puzzle", state="visible", timeout=12000)
                time.sleep(0.7)

                info = page.evaluate(
                    """() => {
                        const bg = document.getElementById('aliyunCaptcha-img');
                        const pc = document.getElementById('aliyunCaptcha-puzzle');
                        const track = document.getElementById('aliyunCaptcha-sliding-body');
                        const slider = document.getElementById('aliyunCaptcha-sliding-slider');
                        return {
                            bg_src: bg.src,
                            pc_src: pc.src,
                            bg_rect: bg.getBoundingClientRect().toJSON(),
                            pc_rect: pc.getBoundingClientRect().toJSON(),
                            track_rect: track.getBoundingClientRect().toJSON(),
                            slider_rect: slider.getBoundingClientRect().toJSON(),
                        };
                    }"""
                )
                bg_bytes = _decode_data_uri(info["bg_src"]) or img_cache.get(info["bg_src"]) or context.request.get(info["bg_src"]).body()
                pc_bytes = _decode_data_uri(info["pc_src"]) or img_cache.get(info["pc_src"]) or context.request.get(info["pc_src"]).body()

                target_dx, score = _find_aliyun_gap_x(bg_bytes, pc_bytes, float(info["bg_rect"]["width"]))
                self._log.info(f"阿里云拼图尝试 {attempt}/{max_attempts}: target_dx={target_dx:.1f}px, score={score:.3f}")

                # 实时闭环拖动：先小幅过冲再微调回拉，贴近真人减速手感
                sx = float(info["slider_rect"]["x"]) + float(info["slider_rect"]["width"]) / 2.0
                sy = float(info["slider_rect"]["y"]) + float(info["slider_rect"]["height"]) / 2.0
                max_slider = float(info["track_rect"]["width"]) - float(info["slider_rect"]["width"])
                init_pc_x = float(info["pc_rect"]["x"])

                page.evaluate(
                    """() => {
                        window.__captcha_result = null;
                        try { localStorage.removeItem('captcha_result'); } catch (e) {}
                    }"""
                )
                page.mouse.move(sx + random.uniform(-2.0, 2.0), sy + random.uniform(-1.5, 1.5))
                time.sleep(random.uniform(0.10, 0.18))
                page.mouse.down()
                time.sleep(random.uniform(0.06, 0.12))

                cur_offset = 0.0
                actual_moved = 0.0
                overshoot = random.uniform(2.5, 5.5) if target_dx < (max_slider - 8.0) else 0.0
                aim_dx = target_dx + overshoot
                settled_overshoot = overshoot == 0.0

                for _step in range(56):
                    pc_now_x = float(page.evaluate("() => document.getElementById('aliyunCaptcha-puzzle').getBoundingClientRect().x"))
                    actual_moved = pc_now_x - init_pc_x
                    remain = (target_dx if settled_overshoot else aim_dx) - actual_moved
                    if abs(remain) <= 1.2:
                        if not settled_overshoot:
                            settled_overshoot = True
                            time.sleep(random.uniform(0.06, 0.12))
                            continue
                        break
                    gain = 1.65 if abs(remain) > 25 else 0.95
                    delta = max(-7.0, min(14.0, remain * 0.34 * gain))
                    if abs(delta) < 1.0:
                        delta = math.copysign(1.0, remain)
                    cur_offset = max(0.0, min(max_slider, cur_offset + delta))
                    page.mouse.move(sx + cur_offset, sy + random.uniform(-1.3, 1.3))
                    time.sleep(random.uniform(0.015, 0.032))

                time.sleep(random.uniform(0.12, 0.24))
                page.mouse.up()

                for _ in range(30):
                    time.sleep(0.2)
                    token = page.evaluate(
                        """() => {
                            if (window.__captcha_result && window.__captcha_result.success && window.__captcha_result.captchaVerifyParam) {
                                return window.__captcha_result.captchaVerifyParam;
                            }
                            try {
                                const raw = localStorage.getItem('captcha_result');
                                if (raw) {
                                    const parsed = JSON.parse(raw);
                                    if (parsed && parsed.success && parsed.captchaVerifyParam) {
                                        return parsed.captchaVerifyParam;
                                    }
                                }
                            } catch (e) {}
                            return null;
                        }"""
                    )
                    if token:
                        try:
                            page.evaluate("() => { try { localStorage.removeItem('captcha_result'); } catch (e) {} }")
                        except Exception:
                            pass
                        self._log.info(f"拼图验证通过（第 {attempt} 次，实移 {actual_moved:.1f}px，目标 {target_dx:.1f}px）")
                        return str(token)
                self._log.warn(f"第 {attempt} 次拼图未通过（实移={actual_moved:.1f}px，目标={target_dx:.1f}px），重建页面重试")
            except Exception as exc:
                self._log.warn(f"第 {attempt} 次拼图验证异常: {exc}")
            finally:
                try:
                    page.close()
                except Exception:
                    pass
            time.sleep(random.uniform(0.8, 1.6))

        raise RuntimeError(f"阿里云拼图连续 {max_attempts} 次未通过")


# ---------- 115 多端防互踢纯 HTTP 扫码协议（可供插件与控制台急救弹窗共用） ----------

def qr_login_115_start(*, app: str = "tv", proxy_url: str | None = None) -> dict[str, Any]:
    norm_app = (app or "tv").strip().lower()
    with httpx.Client(proxy=proxy_url or None, timeout=15.0, headers={"User-Agent": DEFAULT_UA}) as client:
        tok = client.get(f"https://qrcodeapi.115.com/api/1.0/{norm_app}/1.0/token/").json()
        if not tok.get("state") or not isinstance(tok.get("data"), dict):
            raise RuntimeError(f"获取 115 扫码令牌失败: {tok}")
        data = tok["data"]
        uid = str(data["uid"])
        img = client.get(f"https://qrcodeapi.115.com/api/1.0/{norm_app}/1.0/qrcode", params={"uid": uid})
        img.raise_for_status()
        b64 = base64.b64encode(img.content).decode("ascii")
        return {
            "app": norm_app,
            "uid": uid,
            "time": data["time"],
            "sign": str(data["sign"]),
            "qr_image_data_url": f"data:image/png;base64,{b64}",
            "expires_in_sec": 180,
        }


def qr_login_115_poll(*, uid: str, ts: Any, sign: str, proxy_url: str | None = None) -> str:
    with httpx.Client(proxy=proxy_url or None, timeout=12.0, headers={"User-Agent": DEFAULT_UA}) as client:
        try:
            resp = client.get("https://qrcodeapi.115.com/get/status/", params={"uid": uid, "time": ts, "sign": sign})
            body = resp.json()
        except httpx.ReadTimeout:
            return "waiting"
    if not body.get("state"):
        return "expired"
    st = (body.get("data") or {}).get("status")
    return {0: "waiting", 1: "scanned", 2: "confirmed", -1: "expired", -2: "canceled"}.get(st, "waiting")


def qr_login_115_finish(*, uid: str, app: str = "tv", proxy_url: str | None = None) -> dict[str, Any]:
    norm_app = (app or "tv").strip().lower()
    result_app = norm_app
    headers = {"User-Agent": DEFAULT_UA}
    if result_app == "desktop":
        result_app = "web"
    elif result_app in ("windows", "mac", "linux"):
        result_app = f"os_{result_app}"
    elif result_app in ("ios", "qios", "ipad", "qipad"):
        ua_map = {"ios": "UPhone/1.0.0", "qios": "OfficePhone/1.0.0", "ipad": "UPad/1.0.0", "qipad": "OfficePad/1.0.0"}
        headers["User-Agent"] = ua_map[result_app]
        result_app = "ios"

    with httpx.Client(proxy=proxy_url or None, timeout=15.0, headers=headers) as client:
        resp = client.post(f"https://qrcodeapi.115.com/app/1.0/{result_app}/1.0/login/qrcode/", data={"account": uid})
        body = resp.json()
    if not body.get("state") or not isinstance(body.get("data"), dict):
        raise RuntimeError(f"扫码换取 115 会话失败: {body.get('message') or body}")
    data = body["data"]
    cookies = {str(k): str(v) for k, v in (data.get("cookie") or {}).items() if k and v is not None}
    for k, v in resp.cookies.items():
        cookies.setdefault(str(k), str(v))
    uid_cookie = cookies.get("UID", "")
    m = re.search(r"^\d+_([A-Za-z0-9]{1,4})_\d+$", uid_cookie)
    return {
        "cookies": cookies,
        "user_id": str(data.get("user_id") or data.get("USER_ID") or ""),
        "user_name": str(data.get("user_name") or data.get("USER_NAME") or ""),
        "slot_tag": f"{norm_app} · {m.group(1)}" if m else norm_app,
    }
