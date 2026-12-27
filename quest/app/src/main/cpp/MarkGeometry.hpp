#pragma once
#include "Inspection.hpp"

namespace land {
enum class Sketch { Path, Circle, Rectangle };
inline const char* sketchName(Sketch shape) {
    return shape == Sketch::Circle ? "Circle" : shape == Sketch::Rectangle ? "Rectangle" : "Path";
}

// Closed paths use the same two control points and order as landscape/edit-tools.ts.
// All heights come from the displayed mesh. No geometry is generated in Java.
struct MarkGeometry {
    std::vector<V> boundary;
    std::vector<float> cuts;
    // Cap the additional display intervals. Even at the limit a covered line
    // retains its original vertices, with heights from the current scene.
    static constexpr size_t detailBudget = 24000;

    template <class Draw>
    void drape(V a, V b, const Terrain& terrain, const InspectionCoverage& coverage, size_t& budget,
               Draw draw) {
        auto start = terrain.ground(a.x, a.z);
        auto finish = terrain.ground(b.x, b.z);
        if (!start || !finish)
            return;
        if (budget) {
            terrain.crossings(a, b, cuts);
            if (cuts.size() - 1 <= budget) {
                budget -= cuts.size() - 1;
                std::sort(cuts.begin(), cuts.end());
                float previous = 0;
                for (float t : cuts) {
                    if (t <= previous)
                        continue;
                    auto mid = a + (b - a) * ((t + previous) * .5f);
                    auto p = a + (b - a) * t;
                    auto next = t == 1.f ? finish : terrain.ground(p.x, p.z);
                    if (start && next && terrain.ground(mid.x, mid.z))
                        draw(*start, *next);
                    start = next;
                    previous = t;
                }
                return;
            }
            budget = 0;
        }
        if (coverage.covers(a, b))
            draw(*start, *finish);
    }

    // Test in plan coordinates. A mark may touch or follow the property boundary.
    static double side(V a, V b, V p) {
        return double(b.x - a.x) * (p.z - a.z) - double(b.z - a.z) * (p.x - a.x);
    }
    bool inside(V p) const {
        if (boundary.empty())
            return true;
        bool result = false;
        V a = boundary.back();
        for (V b : boundary) {
            const double cross = side(a, b, p);
            if (std::abs(cross) < 1e-7 && p.x >= std::min(a.x, b.x) && p.x <= std::max(a.x, b.x) &&
                p.z >= std::min(a.z, b.z) && p.z <= std::max(a.z, b.z))
                return true;
            if ((a.z > p.z) != (b.z > p.z) && (cross > 0) == (b.z > a.z))
                result = !result;
            a = b;
        }
        return result;
    }
    // Consecutive vertices can both be inside yet cross a concave notch or
    // a DEM hole. Verify every interval between boundary intersections.
    bool edge(V a, V b, const InspectionCoverage& coverage) const {
        if ((b - a).planar() < 1e-6f || !coverage.covers(a, b))
            return false;
        if (boundary.empty())
            return true;
        std::vector<float> cuts;
        V c = boundary.back();
        for (V d : boundary) {
            const double u = side(a, b, c), v = side(a, b, d);
            if ((u <= 0 && v >= 0) || (v <= 0 && u >= 0)) {
                const double start = side(c, d, a), end = side(c, d, b);
                if (start != end) {
                    const double t = start / (start - end);
                    if (t > 0 && t < 1)
                        cuts.push_back(float(t));
                }
            }
            c = d;
        }
        if (cuts.empty())
            return inside((a + b) * .5f);
        std::sort(cuts.begin(), cuts.end());
        cuts.push_back(1);
        float prev = 0;
        for (float t : cuts) {
            if (t > prev && !inside(a + (b - a) * ((prev + t) * .5f)))
                return false;
            prev = t;
        }
        return true;
    }

    // Reuse the same bounded storage for live aim, the locked preview and save.
    bool outline(Sketch shape, V a, V b, const Terrain& terrain, const InspectionCoverage& coverage,
                 std::vector<V>& result) const {
        result.clear();
        if (shape == Sketch::Path || terrain.indices.empty())
            return false;
        const V end = terrain.vertices.back().point;
        const std::array<V, 4> corners{a, V{b.x, 0, a.z}, b, V{a.x, 0, b.z}};
        int count = shape == Sketch::Circle ? 64 : 4;
        for (int i = 0; i < count; ++i) {
            V p = shape == Sketch::Circle ? a + (b - a).spin(i * pi / 32) : corners[i];
            if (p.x < 0 || p.z < 0 || p.x > end.x || p.z > end.z)
                return false;
            auto ground = terrain.ground(p.x, p.z);
            if (!ground || !inside(p) || (i && !edge(result.back(), p, coverage)))
                return false;
            result.push_back(*ground);
        }
        if (!edge(result.back(), result.front(), coverage))
            return false;
        result.push_back(result.front());
        return true;
    }
};
} // namespace land
