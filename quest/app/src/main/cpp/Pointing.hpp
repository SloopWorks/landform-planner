#pragma once
#include "Spatial.hpp"

namespace land {
// Keep an action paired with its own ray until the current UI has been placed.
// A resting Touch controller can still report a tracked pose during hand use.
enum Source { LeftTouch, RightTouch, LeftHand, RightHand, SourceCount };
struct Pointer {
    optional<Ray> ray;
    bool click{};
    optional<V> grip;
    // A valid selection can continue through fingertip occlusion without a zoom grip.
    bool held{};
};

// Losing the trigger action is not a release. Drop the unusable ray and keep
// the latch so a held trigger cannot start a new action on reconnection.
class TouchTrigger {
    bool down{};

  public:
    void sample(Pointer& pointer, bool active, float value) {
        if (!active) {
            pointer.ray.reset();
            return;
        }
        if (value < .28f)
            down = false;
        else if (!down && value > .65f) {
            down = true;
            pointer.click = pointer.ray.has_value();
        }
        pointer.held = down;
    }
};

struct Inputs {
    V head, forward;
    std::array<Pointer, SourceCount> pointers{};
    float turn{}, zoom{}, east{}, north{};
    bool menu{}, back{}, reset{}, finish{}, headAim{};

    // Explicit press > enabled control > panel > free ray. Prefer hands
    // over resting controllers, then keep the current side to avoid flicker.
    template <class Enabled>
    int pointingAt(const Quad& quad, bool panel, int active, Enabled enabled,
                   const Quad* legend = nullptr, bool legendPaged = false) const {
        int best = -1, rank = -1;
        for (int i = 0; i < SourceCount; ++i) {
            auto& pointer = pointers[i];
            if (!pointer.ray)
                continue;
            int score = (i == active) + 2 * (i >= LeftHand);
            if (auto uv = quad.target(*pointer.ray)) {
                if (enabled(panel ? buttonAt(*uv) : dockAt(*uv)))
                    score += 8;
                else if (panel)
                    score += 4;
            } else if (!panel && legend) {
                if (auto hit = legend->target(*pointer.ray))
                    score += legendEnabled(legendAt(*hit), legendPaged) ? 8 : 4;
            }
            if (pointer.click)
                score += 32;
            if (score > rank) {
                best = i;
                rank = score;
            }
        }
        return best;
    }
};

struct Pinches {
    bool index{}, middle{}, ring{}, little{};
};
// One gesture per pinch. Wait for release after a tracking gap or a system
// gesture so a held finger cannot select a control on return.
class HandGestures {
    enum Phase { Blocked, Ready, Timing, Held, HoldingIndex };
    Phase phase = Blocked;
    float elapsed = 0;

  public:
    void cancel() { phase = Blocked; }
    void sample(Inputs& in, Source side, Pinches pinch, float dt, optional<V> grip = {}) {
        if (!pinch.index && !pinch.middle && !pinch.ring && !pinch.little) {
            if (phase == Timing)
                in.menu = true;
            phase = Ready;
            return;
        }
        if (pinch.index && (phase == Ready || phase == HoldingIndex)) {
            auto& pointer = in.pointers[side];
            pointer.click = phase == Ready;
            pointer.grip = grip;
            pointer.held = true;
            phase = HoldingIndex;
            return;
        }
        if (phase == HoldingIndex)
            phase = Held;
        if (phase == Ready) {
            if (pinch.middle) {
                phase = Timing;
                elapsed = 0;
                return;
            } else if (pinch.ring)
                in.back = true;
            else
                in.reset = true;
            phase = Held;
        } else if (phase == Timing) {
            if (!pinch.middle)
                phase = Blocked;
            else if ((elapsed += dt) >= .55f) {
                in.headAim = true;
                phase = Held;
            }
        }
    }
};

// The two pinches grip a horizontal tabletop. Measure both scale and yaw
// from the original grip so small tracking errors cannot accumulate.
class HandZoom {
    float baseline = 0, startScale = 0, startYaw = 0, startBearing = 0;
    bool blocked = false;

  public:
    bool active() const { return baseline > 0; }
    bool untilRelease() const { return active() || blocked; }
    void stop() {
        baseline = 0;
        blocked = true;
    }
    bool update(const Inputs& input, bool allowed, float dt, float span, float& scale, float& yaw) {
        const auto& left = input.pointers[LeftHand];
        const auto& right = input.pointers[RightHand];
        if (!left.held && !right.held && !left.grip && !right.grip) {
            baseline = 0;
            blocked = false;
            return false;
        }
        if (!allowed || blocked || !left.ray || !right.ray || !left.grip || !right.grip) {
            // Missing fingertip positions do not count as releasing a pinch.
            if (!allowed || active() || (left.held && right.held))
                stop();
            return false;
        }
        const V across = *right.grip - *left.grip;
        const float distance = across.planar();
        // A nearly vertical grip has no reliable horizontal bearing.
        if (!std::isfinite(distance) || !std::isfinite(across.y) || distance < .065f || distance > 1.9f) {
            stop();
            return false;
        }
        const float bearing = std::atan2(across.z, across.x);
        if (!active()) {
            baseline = distance;
            startScale = scale;
            startYaw = yaw;
            startBearing = bearing;
        }
        const float target = std::clamp(startScale * distance / baseline, .3f / span, 7.5f / span);
        const float smoothing = 1.f - std::exp(-dt * 24.f);
        scale += (target - scale) * smoothing;

        // Keep a straight spread steady. Ease along the shortest arc even
        // when either the hand bearing or the current yaw crosses ±π.
        float turn = std::remainder(bearing - startBearing, 2.f * pi);
        if (std::abs(turn) < pi / 180.f)
            turn = 0;
        yaw += std::remainder(turn - (yaw - startYaw), 2.f * pi) * smoothing;
        return true;
    }
};
} // namespace land
