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

// The inspector shares the expanded panel's controls, but leaves the
// terrain available for pointing outside its rectangle.
enum class PanelMode { Strip, Inspector, Modal };

struct Inputs {
    V head, forward;
    std::array<Pointer, SourceCount> pointers{};
    float turn{}, zoom{}, east{}, north{};
    bool menu{}, back{}, reset{}, finish{}, headAim{};

    // Explicit press > enabled control > panel > free ray. Prefer hands
    // over resting controllers, then keep the current side to avoid flicker.
    template <class Enabled>
    int pointingAt(const Quad& quad, PanelMode mode, int active, Enabled enabled,
                   const Quad* legend = nullptr, bool legendPaged = false) const {
        const bool panel = mode != PanelMode::Strip;
        int best = -1, rank = -1;
        for (int i = 0; i < SourceCount; ++i) {
            auto& pointer = pointers[i];
            if (!pointer.ray)
                continue;
            // Don't let a parked controller aimed at Details hide a hand's
            // map preview. An explicit trigger still beats a hovering hand.
            const int handPriority = mode == PanelMode::Inspector ? 16 : 2;
            int score = (i == active) + handPriority * (i >= LeftHand);
            if (auto uv = quad.target(*pointer.ray)) {
                if (enabled(panel ? buttonAt(*uv) : dockAt(*uv)))
                    score += 8;
                else if (mode == PanelMode::Modal)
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

// Measure all three motions from pickup to avoid accumulating tracking noise.
// The midpoint moves the table. The line between pinches scales and turns it.
class TabletopGesture {
    struct Pickup {
        V midpoint, axis;
        float depth, width, bearing;
        Placement table;
    };
    optional<Pickup> pickup;
    float travel = 0;
    bool blocked = false;

    static bool finite(V p) { return std::isfinite(p.x) && std::isfinite(p.y) && std::isfinite(p.z); }
    static bool tracked(const Pointer& p) {
        return p.ray && p.grip && finite(*p.grip) && finite(p.ray->start) && finite(p.ray->dir);
    }

  public:
    bool active() const { return pickup.has_value(); }
    bool untilRelease() const { return active() || blocked; }
    void stop() {
        pickup.reset();
        blocked = true;
    }
    bool update(const Inputs& input, bool allowed, float dt, float span, Placement& table) {
        const auto& left = input.pointers[LeftHand];
        const auto& right = input.pointers[RightHand];
        if (!left.held && !right.held && !left.grip && !right.grip) {
            pickup.reset();
            blocked = false;
            return false;
        }
        if (!allowed || blocked || !tracked(left) || !tracked(right)) {
            // Missing fingertip positions do not count as releasing a pinch.
            if (!allowed || active() || (left.held && right.held))
                stop();
            return false;
        }
        const V across = *right.grip - *left.grip;
        const V midpoint = *left.grip + across * .5f;
        const float width = across.planar();
        // A nearly vertical grip has no reliable horizontal bearing.
        if (!finite(midpoint) || width < .065f || width > 1.9f || !finite(input.head) ||
            !finite(input.forward) || !finite(table.anchor) || !std::isfinite(table.yaw) ||
            !std::isfinite(table.scale) || !std::isfinite(dt) || dt < 0 || !std::isfinite(span) ||
            span <= 0) {
            stop();
            return false;
        }
        const float bearing = std::atan2(across.z, across.x);
        if (!pickup) {
            // Freeze the horizontal direction to the center, even if the wearer
            // subsequently looks or leans elsewhere. Directly above the center,
            // use the pickup heading or the table's own north when looking down.
            const V offset = table.anchor - input.head;
            const float depth = offset.planar();
            V axis = offset.flat();
            if (depth < .001f)
                axis = input.forward.planar() > .04f ? input.forward.flat() : V{0, 0, -1}.spin(table.yaw);
            pickup = Pickup{midpoint, axis, depth, width, bearing, table};
            travel = 0;
            return true;
        }

        // If the wearer stepped inside or outside the reach limits, allow a
        // smooth return to range without snapping the model on the first pinch.
        const auto& start = *pickup;
        const float push = dot(midpoint - start.midpoint, start.axis);
        const float minTravel = std::min(travel, .45f - start.depth);
        const float maxTravel = std::max(travel, 3.f - start.depth);
        travel = std::clamp(push, minTravel, maxTravel);
        table.anchor = start.table.anchor + start.axis * travel;
        const float target = std::clamp(start.table.scale * width / start.width, .3f / span, 7.5f / span);
        const float smoothing = 1.f - std::exp(-dt * 24.f);
        table.scale += (target - table.scale) * smoothing;

        // Keep a straight spread steady. Ease along the shortest arc even
        // when either the hand bearing or the current yaw crosses ±π.
        float turn = std::remainder(bearing - start.bearing, 2.f * pi);
        if (std::abs(turn) < pi / 180.f)
            turn = 0;
        table.yaw += std::remainder(turn - (table.yaw - start.table.yaw), 2.f * pi) * smoothing;
        return true;
    }
};
} // namespace land
