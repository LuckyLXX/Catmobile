import { describe, expect, it } from "vitest";
import {
  clampZoom,
  computeDecodeCrop,
  computePinchZoom,
  computeViewfinderAspectRatio,
  formatCameraShortLabel,
  formatZoomLabel,
  rankCameras,
  resolveZoomConfig,
  shouldSwitchToPreferredCamera
} from "./camera-scanner";

describe("camera-scanner", () => {
  it("ranks primary Android rear camera (camera2 0) ahead of telephoto, macro, and front lenses", () => {
    const devices = [
      { deviceId: "cam-front", kind: "videoinput" as const, label: "camera2 1, facing front" },
      { deviceId: "cam-tele", kind: "videoinput" as const, label: "camera2 3, facing back telephoto" },
      { deviceId: "cam-aux", kind: "videoinput" as const, label: "camera2 2, facing back" },
      { deviceId: "cam-main", kind: "videoinput" as const, label: "camera2 0, facing back" },
      { deviceId: "cam-macro", kind: "videoinput" as const, label: "camera2 4, facing back macro" },
      { deviceId: "mic-1", kind: "audioinput" as const, label: "Default Microphone" }
    ];

    const ranked = rankCameras(devices);
    expect(ranked.map((d) => d.deviceId)).toEqual([
      "cam-main",
      "cam-aux",
      "cam-macro",
      "cam-tele",
      "cam-front"
    ]);
  });

  it("ranks iOS Back Triple Camera ahead of Ultra Wide and Telephoto", () => {
    const devices = [
      { deviceId: "tele", kind: "videoinput" as const, label: "Back Telephoto Camera" },
      { deviceId: "ultra", kind: "videoinput" as const, label: "Back Ultra Wide Camera" },
      { deviceId: "triple", kind: "videoinput" as const, label: "Back Triple Camera" },
      { deviceId: "front", kind: "videoinput" as const, label: "Front Camera" }
    ];

    const ranked = rankCameras(devices);
    expect(ranked[0]?.deviceId).toBe("triple");
    expect(ranked[1]?.deviceId).toBe("ultra");
    expect(ranked[2]?.deviceId).toBe("tele");
    expect(ranked[3]?.deviceId).toBe("front");
  });

  it("recommends switching when initial stream picked secondary or telephoto rear camera", () => {
    const ranked = rankCameras([
      { deviceId: "cam-main", kind: "videoinput", label: "camera2 0, facing back" },
      { deviceId: "cam-aux", kind: "videoinput", label: "camera2 2, facing back" },
      { deviceId: "cam-tele", kind: "videoinput", label: "camera2 3, facing back telephoto" }
    ]);

    expect(shouldSwitchToPreferredCamera("cam-aux", ranked)?.deviceId).toBe("cam-main");
    expect(shouldSwitchToPreferredCamera("cam-tele", ranked)?.deviceId).toBe("cam-main");
    expect(shouldSwitchToPreferredCamera("cam-main", ranked)).toBeNull();
  });

  it("resolves hardware zoom config with 1.0x default when supported, and falls back to digital zoom", () => {
    const ultraWideCap = resolveZoomConfig({ zoom: { min: 0.5, max: 10, step: 0.1 } });
    expect(ultraWideCap).toEqual({
      mode: "hardware",
      min: 0.5,
      max: 10,
      step: 0.1,
      defaultZoom: 1
    });

    const highMinCap = resolveZoomConfig({ zoom: { min: 2, max: 8, step: 0.2 } });
    expect(highMinCap.defaultZoom).toBe(2);

    const digitalFallback = resolveZoomConfig(null);
    expect(digitalFallback).toEqual({
      mode: "digital",
      min: 1,
      max: 4,
      step: 0.1,
      defaultZoom: 1
    });
  });

  it("computes clamped pinch zoom cleanly", () => {
    expect(computePinchZoom(1, 100, 200, 0.5, 8)).toBe(2);
    expect(computePinchZoom(2, 200, 50, 0.5, 8)).toBe(0.5);
    expect(computePinchZoom(3, 100, 500, 1, 4)).toBe(4);
    expect(clampZoom(1.2345, 1, 4)).toBe(1.23);
  });

  it("clamps viewfinder aspect ratio and computes digital decode crop", () => {
    expect(computeViewfinderAspectRatio(720, 960)).toBe(0.75);
    expect(computeViewfinderAspectRatio(720, 1280)).toBe(0.62);
    expect(computeViewfinderAspectRatio(1920, 1080)).toBe(1.5);

    const crop1x = computeDecodeCrop(1920, 1080, 1, 720);
    expect(crop1x).toEqual({ sx: 0, sy: 0, sw: 1920, sh: 1080, dw: 720, dh: 405 });

    const crop2x = computeDecodeCrop(1200, 800, 2, 720);
    expect(crop2x).toEqual({ sx: 300, sy: 200, sw: 600, sh: 400, dw: 600, dh: 400 });
  });

  it("formats camera and zoom labels", () => {
    expect(formatZoomLabel(1)).toBe("1.0x");
    expect(formatZoomLabel(2.5)).toBe("2.5x");
    expect(
      formatCameraShortLabel(
        { deviceId: "0", label: "camera2 0, facing back", score: 150, isBack: true },
        0,
        3
      )
    ).toBe("主摄 1/3");
    expect(
      formatCameraShortLabel(
        { deviceId: "3", label: "Back Telephoto Camera", score: 20, isBack: true },
        2,
        3
      )
    ).toBe("长焦 3/3");
  });
});
