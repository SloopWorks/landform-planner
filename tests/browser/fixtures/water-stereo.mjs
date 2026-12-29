// Poses, events and eye viewports only. The production dialog supplies the
// study, scene, projection composition, controls and all the WebGL shaders.
export function stereoSession() {
  const viewer = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const projectionMatrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, -1, 0, 0, -0.06, 0]);
  const views = [0, 1].map((i) => {
    const matrix = viewer.slice();
    matrix[12] = i ? -0.032 : 0.032;
    return { i, projectionMatrix, transform: { inverse: { matrix } } };
  });
  class Session extends EventTarget {
    visibilityState = "visible";
    environmentBlendMode = "alpha-blend";
    async requestReferenceSpace() {
      return new EventTarget();
    }
    updateRenderState(s) {
      this.gl = s.baseLayer.gl;
    }
    requestAnimationFrame(cb) {
      this.frame = cb;
    }
    async end() {
      this.dispatchEvent(new Event("end"));
    }
    eyes(tracked = true) {
      this.frame(performance.now(), {
        getViewerPose: () => (tracked ? { transform: { matrix: viewer }, views } : null),
      });
      const gl = this.gl;
      return views.map(({ i }) => {
        const rgba = new Uint8Array(4 * 256 * 256);
        gl.readPixels(i * 256, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
        if (gl.getError()) throw Error("Stereo water readback failed");
        let alpha = 0,
          blue = 0,
          red = 0,
          gold = 0;
        for (let k = 0; k < rgba.length; k += 4) {
          if (rgba[k + 3]) alpha++;
          if (rgba[k] > 220 && rgba[k + 1] < 25 && rgba[k + 2] < 25) red++;
          if (rgba[k] < 185 && rgba[k + 1] > 130 && rgba[k + 2] > 220) blue++;
          if (rgba[k] > 225 && rgba[k + 1] > 115 && rgba[k + 1] < 235 && rgba[k + 2] < 110) gold++;
        }
        return { alpha, blue, red, gold };
      });
    }
  }
  Object.defineProperty(navigator, "xr", {
    value: {
      isSessionSupported: async () => true,
      requestSession: async (kind) => {
        const session = new Session();
        session.kind = kind;
        window.waterSession = session;
        return session;
      },
    },
  });
  WebGL2RenderingContext.prototype.makeXRCompatible = async () => {};
  window.XRWebGLLayer = class {
    constructor(_, gl) {
      this.gl = gl;
      this.framebuffer = null;
    }
    getViewport({ i }) {
      return { x: i * 256, y: 0, width: 256, height: 256 };
    }
  };
}

export async function launchStereo(page, kind) {
  await page.locator('[data-view="' + kind + '"]').click();
  await page.waitForFunction(
    (type) => window.waterSession?.kind === type && !!waterSession.frame,
    "immersive-" + kind,
  );
  return page.evaluate(() => waterSession.eyes());
}
