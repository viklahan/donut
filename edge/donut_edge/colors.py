"""Dominant body colour of a vehicle crop (HSV heuristics tuned on Caltrans footage)."""
import cv2
import numpy as np


def get_vehicle_color(bgr_crop: np.ndarray) -> str:
    if bgr_crop is None or bgr_crop.size == 0:
        return ""
    h, w = bgr_crop.shape[:2]
    if h < 12 or w < 12:
        return ""

    roi = bgr_crop[: int(h * 0.65), :]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    H, S, V = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]

    v_mean = float(np.mean(V))
    s_mean = float(np.mean(S))

    # achromatic — black must be checked before white (dark + low-sat fails white check anyway
    # but ordering makes intent clear); silver catches washed-out distant vehicles
    if v_mean < 55:
        return "black"
    if v_mean > 178 and s_mean < 60:   # was 195/45 — outdoor white is often slightly tinted
        return "white"
    if s_mean < 28:                     # was 38 — distance + overcast kill saturation
        return "silver"

    # chromatic: scale minimum pixel count with crop size (was hardcoded 80)
    min_px = max(20, (roi.shape[0] * roi.shape[1]) // 20)
    mask = (S > 40) & (V > 50)          # was S>55 V>55 — loosened for washed-out footage
    if mask.sum() < min_px:
        return "silver"

    h_vals  = H[mask]
    s_weights = S[mask].astype(float)   # weight by saturation — vivid pixels dominate
    hist, _ = np.histogram(h_vals, bins=18, range=(0, 180), weights=s_weights)

    # red wraps: hue 0-10 (bin 0) and 170-180 (bin 17) are both red — merge before argmax
    # so a red car split across both ends still wins over other colors
    hist[0] += hist[17]
    hist[17] = 0
    peak_bin = int(np.argmax(hist))
    peak_hue = peak_bin * 10 + 5        # +5 = centre of bin (was missing, caused ~5° boundary errors)

    if   peak_bin == 0:    return "red"
    elif peak_hue < 28:    return "orange"
    elif peak_hue < 42:    return "yellow"
    elif peak_hue < 88:    return "green"
    elif peak_hue < 108:   return "teal"
    elif peak_hue < 130:   return "blue"
    elif peak_hue < 165:   return "purple"
    return "silver"
