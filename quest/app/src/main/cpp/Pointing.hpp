#pragma once
#include "Spatial.hpp"

namespace land {
// Keep an action paired with its own ray until the current UI has been placed.
// A resting Touch controller can still report a tracked pose during hand use.
enum Source { LeftTouch, RightTouch, LeftHand, RightHand, SourceCount };
struct Pointer {
    optional<Ray> ray;
    bool click{};
};
struct Inputs {
    V head, forward;
    std::array<Pointer, SourceCount> pointers{};
    float turn{}, zoom{}, east{}, north{};
    bool menu{}, back{}, reset{}, finish{}, headAim{};

    // Explicit press > enabled control > panel > free ray. Prefer hands
    // over resting controllers, then keep the current side to avoid flicker.
    template <class Enabled>
    int pointingAt(const Quad& quad, bool panel, int active, Enabled enabled) const {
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
    enum Phase { Blocked, Ready, Timing, Held };
    Phase phase = Blocked;
    float elapsed = 0;

  public:
    void cancel() { phase = Blocked; }
    void sample(Inputs& in, Source side, Pinches pinch, float dt) {
        if (!pinch.index && !pinch.middle && !pinch.ring && !pinch.little) {
            if (phase == Timing)
                in.menu = true;
            phase = Ready;
            return;
        }
        if (phase == Ready) {
            if (pinch.index)
                in.pointers[side].click = true;
            else if (pinch.middle) {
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
} // namespace land
