#pragma once
#include "Spatial.hpp"

namespace land {
// Sky geometry has direction, not position. Both eyes see the same distant
// horizon independent of the table, headset translations and field coordinates.
struct SkyVertex {
    V ray, tint;
};
inline std::vector<SkyVertex> pineRidge() {
    std::vector<SkyVertex> output;
    auto vertex = [](float angle, float y, V tint) -> SkyVertex {
        return {{std::sin(angle), y, -std::cos(angle)}, tint};
    };
    auto triangle = [&](SkyVertex a, SkyVertex b, SkyVertex c) { output.insert(output.end(), {a, b, c}); };
    constexpr int segments = 192;
    constexpr float step = 2 * pi / segments;
    const V high{.085f, .18f, .26f}, horizon{.53f, .65f, .61f}, floor{.027f, .068f, .077f};
    auto band = [&](float a, float b, float y1, float y2, float low, V color, V base) {
        auto l = vertex(a, y1, color), r = vertex(b, y2, color), p = vertex(a, low, base),
             q = vertex(b, low, base);
        triangle(l, p, r);
        triangle(r, p, q);
    };
    for (int i = 0; i < segments; i++) {
        float a = step * i, b = step * (i + 1);
        triangle({{0, 1, 0}, high}, vertex(a, 1, high), vertex(b, 1, high));
        band(a, b, 1, 1, .03f, high, horizon);
        band(a, b, .03f, .03f, -1, horizon, floor);
        triangle({{0, -1, 0}, floor}, vertex(a, -1, floor), vertex(b, -1, floor));
    }
    for (int k = 0; k < 3; k++) {
        auto elevation = [k](float a) {
            return .075f - .103f * k + .039f * std::sin(5 * a + k * 2) + .018f * std::cos(11 * a + k) +
                   .008f * std::cos(29 * a + k);
        };
        const V ridge[] = {{.30f, .42f, .44f}, {.14f, .28f, .30f}, {.058f, .154f, .152f}};
        for (int i = 0; i < segments; i++) {
            float a = step * i, b = a + step, y = elevation(a);
            band(a, b, y, elevation(b), -1, ridge[k], floor);
            if (k == 0)
                continue;
            // Layered, staggered conifer silhouettes. One static draw per eye.
            float h = .053f + (.013f * k) * (1 + std::sin(117 * a + 4 * k));
            for (int n = 0; n < 3; n++) {
                float w = (3 - n) * .0058f, base = y + h * n * .23f - .005f;
                triangle(vertex(a - w, base, ridge[k]), vertex(a, base + h * .56f, ridge[k]),
                         vertex(a + w, base, ridge[k]));
            }
        }
    }
    return output;
}
} // namespace land
