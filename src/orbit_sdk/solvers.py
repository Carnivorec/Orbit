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

    def turnstile(self, page: Any, *, timeout: float = 45.0) -> bool:
        """融合 Camoufox 可见 Turnstile frame 定位 + 外层容器尺寸兜底点击。"""
        deadline = time.monotonic() + timeout
        click_schedule = [2.0, 6.0, 11.0, 17.0, 24.0, 32.0, 40.0]
        start = time.monotonic()
        next_idx = 0

        while time.monotonic() < deadline:
            # 1) 检查是否已经拿到 token 或已脱离挑战页
            state = page.evaluate(
                """() => {
                    const title = (document.title || '').toLowerCase();
                    const bodyTxt = (document.body?.innerText || '').slice(0, 600);
                    const isChallenge =
                        title.includes('just a moment') ||
                        title.includes('请稍候') ||
                        title.includes('安全验证') ||
                        title.includes('attention required') ||
                        bodyTxt.includes('正在进行安全验证') ||
                        bodyTxt.includes('请验证您是真人') ||
                        bodyTxt.includes('Verify you are human');
                    const inputs = Array.from(document.querySelectorAll('input[name="cf-turnstile-response"]'));
                    const tokenLen = inputs.reduce((m, el) => Math.max(m, (el.value || '').trim().length), 0);
                    return { isChallenge, inputCount: inputs.length, tokenLen };
                }"""
            )
            if state["tokenLen"] > 20 and not state["isChallenge"]:
                self._log.info(f"Turnstile 验证通过 (token_len={state['tokenLen']})")
                return True
            if not state["isChallenge"] and state["inputCount"] == 0 and (time.monotonic() - start) > 3.0:
                return True

            elapsed = time.monotonic() - start
            if next_idx < len(click_schedule) and elapsed >= click_schedule[next_idx]:
                next_idx += 1
                clicked = self._click_turnstile_once(page)
                if clicked:
                    self._log.info(f"已执行 Turnstile 第 {next_idx} 次拟人点击")
            time.sleep(0.6)
        return False

    def _click_turnstile_once(self, page: Any) -> bool:
        vp = page.viewport_size or {"width": 1280, "height": 800}
        # 优先策略：定位 challenges.cloudflare.com 可见 iframe
        best_box = None
        best_area = 0.0
        for frame in page.frames:
            host = urlsplit(frame.url or "").hostname or ""
            if host != "challenges.cloudflare.com" and "/cdn-cgi/challenge-platform" not in (frame.url or ""):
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
                best_box = box

        # 策略 2：通过 input[name="cf-turnstile-response"] 就近定位外层容器（适配封闭 shadow root 中文验证页）
        if best_box is None:
            cand = page.evaluate(
                """() => {
                    const inp = document.querySelector('input[name="cf-turnstile-response"]');
                    if (inp) {
                        let cur = inp.parentElement;
                        for (let i = 0; i < 6 && cur; i++) {
                            const r = cur.getBoundingClientRect();
                            if (r.width >= 200 && r.width <= 460 && r.height >= 48 && r.height <= 120) {
                                return { x: r.x, y: r.y, width: r.width, height: r.height };
                            }
                            cur = cur.parentElement;
                        }
                    }
                    // 策略 3：整页按 Turnstile 典型容器尺寸筛选（兼容宽 240~380, 高 52~95）
                    for (const el of document.querySelectorAll('div, iframe')) {
                        const r = el.getBoundingClientRect();
                        if (r.width >= 240 && r.width <= 380 && r.height >= 52 && r.height <= 95 && r.top >= 40 && r.left >= 0) {
                            return { x: r.x, y: r.y, width: r.width, height: r.height };
                        }
                    }
                    return null;
                }"""
            )
            best_box = cand

        if not best_box:
            return False

        target_x = best_box["x"] + 28.0 + random.uniform(-2.0, 2.0)
        target_y = best_box["y"] + best_box["height"] / 2.0 + random.uniform(-2.0, 2.0)
        start_x = min(vp["width"] - 20.0, target_x + random.uniform(90.0, 170.0))
        start_y = max(20.0, min(vp["height"] - 20.0, target_y + random.uniform(-80.0, 80.0)))
        _human_move_curve(page, start_x, start_y, target_x, target_y)
        return True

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
