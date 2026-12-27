#pragma once
#include "Pointing.hpp"

namespace land {
// Persist only offsets from the viewer's level frame (in metres) and
// two scale factors. Room coordinates and poses are transient.
struct PanelShape {
    float x{}, y{}, width = 1, height = 1;
    bool operator==(const PanelShape&) const = default;

    PanelShape bounded() const {
        if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(width) || !std::isfinite(height))
            return {};
        return {std::clamp(x, -.70f, .70f), std::clamp(y, -.60f, .60f), std::clamp(width, .8f, 1.25f),
                std::clamp(height, .8f, 1.25f)};
    }
};

struct PanelLayout {
    PanelShape strip, panel;
    bool operator==(const PanelLayout&) const = default;

    using Values = std::array<float, 8>;
    Values values() const {
        return {strip.x, strip.y, strip.width, strip.height, panel.x, panel.y, panel.width, panel.height};
    }
    static PanelLayout restore(const Values& v) {
        auto shape = [&](int i) {
            PanelShape saved{v[i], v[i + 1], v[i + 2], v[i + 3]};
            return saved == saved.bounded() ? saved : PanelShape{};
        };
        return {shape(0), shape(4)};
    }
};

class Panels {
    V origin, facing;
    struct Drag {
        int source, key;
        bool expanded;
        V start;
        PanelShape preview;
    };
    optional<Drag> drag;

    PanelShape& saved(bool expanded) { return expanded ? layout.panel : layout.strip; }

  public:
    PanelLayout layout;
    void cancel() { drag.reset(); }
    bool adjusting() const { return drag.has_value(); }
    int handle() const { return drag ? drag->key : -1; }
    int source() const { return drag ? drag->source : -1; }

    void center(V head, V forward) {
        cancel();
        origin = head;
        facing = forward;
    }

    // The frame stays level and independent of the user's custom offset.
    // A glance at the far corner or down at the terrain must not move the HUD.
    bool outOfReach(V head, V forward) const {
        return !drag && (dot(facing, forward) < .52f || (head - origin).length() > .38f);
    }

    Quad surface(bool expanded) const {
        const PanelShape& shape =
            drag && drag->expanded == expanded ? drag->preview : (expanded ? layout.panel : layout.strip);
        const HudPixels pixels = expanded ? panelPixels : stripPixels;
        const float width = expanded ? 1.86f : 1.94f;
        const V right = cross(facing, up);
        return {origin + facing * 1.85f + right * shape.x + up * shape.y, right * (width * shape.width),
                up * (width * pixels.h / pixels.w * shape.height)};
    }

    void begin(int source, int key, bool expanded, V point) {
        drag = Drag{source, key, expanded, point, saved(expanded)};
    }

    // Capture the initiating ray until release, including outside the bounds.
    // Project against the same plane every frame to avoid integrating jitter.
    void update(const Inputs& input, bool expanded, bool headAim) {
        auto& d = *drag;
        const auto& pointer = input.pointers[d.source];
        if (!pointer.ray || expanded != d.expanded) {
            cancel();
            return;
        }
        if (!pointer.held) {
            saved(expanded) = d.preview;
            cancel();
            return;
        }
        const Ray ray = headAim ? Ray{input.head, input.forward.unit()} : *pointer.ray;
        auto uv = surface(expanded).project(ray);
        if (!uv || uv->z > 4.f) {
            cancel();
            return;
        }
        const V delta = ray.at(uv->z) - d.start;
        const float dx = dot(delta, cross(facing, up));
        PanelShape next = saved(expanded);
        if (d.key == MovePanel) {
            next.x += dx;
            next.y += delta.y;
        } else {
            // Size from the center. The short strip needs less hand travel.
            next.width += dx;
            next.height -= delta.y * (expanded ? 1.5f : 2.5f);
        }
        d.preview = next.bounded();
    }
};
} // namespace land
