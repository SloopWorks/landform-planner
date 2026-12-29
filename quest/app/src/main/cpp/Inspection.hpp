#pragma once
#include "Spatial.hpp"

namespace land {
// Use the actual drawable cells, including the four-corner gap rule. A summed
// area table gives a constant-time, conservative check: never snap through a
// hole or paint an emphasis stroke across unsupported ground.
class InspectionCoverage {
    int cols{}, rows{};
    V extent;
    std::vector<int> missing;

  public:
    void build(const Terrain& terrain, int width, int height) {
        cols = width;
        rows = height;
        missing.clear();
        if (terrain.indices.empty() || terrain.indices.size() == size_t(6 * (cols - 1) * (rows - 1)))
            return;
        extent = terrain.vertices.back().point;
        missing.resize(cols * rows);
        for (size_t i = 0; i < terrain.indices.size(); i += 6)
            missing[terrain.indices[i] + cols + 1] = 1;
        for (int r = 1; r < rows; ++r)
            for (int c = 1; c < cols; ++c) {
                const int i = r * cols + c;
                missing[i] = 1 - missing[i] + missing[i - 1] + missing[i - cols] - missing[i - cols - 1];
            }
    }

    bool covers(V a, V b) const {
        if (missing.empty())
            return true;
        auto cell = [](float position, float span, int count) {
            return std::min(int(std::clamp(position / span, 0.f, 1.f) * (count - 1)), count - 2);
        };
        const int left = cell(std::min(a.x, b.x), extent.x, cols);
        const int right = cell(std::max(a.x, b.x), extent.x, cols) + 1;
        const int top = cell(std::min(a.z, b.z), extent.z, rows) * cols;
        const int bottom = (cell(std::max(a.z, b.z), extent.z, rows) + 1) * cols;
        return missing[bottom + right] - missing[bottom + left] ==
               missing[top + right] - missing[top + left];
    }
};

struct MapFeature {
    enum Kind { Ground, Path, Marker, Annotation, Reach } kind = Ground;
    size_t layer{}, record{};
    bool operator==(const MapFeature&) const = default;
};

struct MapHit {
    V sample, nearest;
    MapFeature feature;
    size_t part{};
    float radiusSquared, score = INFINITY;

    MapHit(V ground, float radius) : sample(ground), nearest(ground), radiusSquared(radius * radius) {}
};

// Index in path order so adjacent segments can be emphasized without copying
// the complete feature into the frame buffer. Each batch spans at most 16
// segments. The scene and annotation budgets cap storage independently.
class InspectionIndex {
    struct Part {
        V a, b;
        MapFeature feature;
        bool point;
    };
    struct Bounds {
        V lo, hi;
        void extend(V p) {
            lo.x = std::min(lo.x, p.x);
            lo.z = std::min(lo.z, p.z);
            hi.x = std::max(hi.x, p.x);
            hi.z = std::max(hi.z, p.z);
        }
        float distanceSquared(V p) const {
            float dx = p.x - std::clamp(p.x, lo.x, hi.x);
            float dz = p.z - std::clamp(p.z, lo.z, hi.z);
            return dx * dx + dz * dz;
        }
    };
    static constexpr size_t batch = 16;
    std::vector<Part> parts;
    std::vector<Bounds> bounds;

  public:
    void clear() {
        parts.clear();
        bounds.clear();
    }
    void add(MapFeature feature, V a, optional<V> b = {}) {
        if (parts.size() % batch == 0)
            bounds.push_back({a, a});
        bounds.back().extend(a);
        if (b)
            bounds.back().extend(*b);
        parts.push_back({a, b.value_or(a), feature, !b});
    }

    template <class Visible>
    void nearest(MapHit& best, const InspectionCoverage& terrain, Visible visible) const {
        for (size_t k = 0; k < bounds.size(); ++k) {
            if (bounds[k].distanceSquared(best.sample) > std::min(best.score, best.radiusSquared))
                continue;
            const size_t end = std::min(parts.size(), (k + 1) * batch);
            for (size_t i = k * batch; i < end; ++i) {
                const auto& part = parts[i];
                if (!visible(part.feature))
                    continue;
                const V edge = part.b - part.a;
                float t = std::clamp(dot(best.sample - part.a, edge) / std::max(.00001f, dot(edge, edge)),
                                     0.f, 1.f);
                const V p = part.a + edge * t;
                const V delta = best.sample - p;
                const float distance = dot(delta, delta);
                // Give a flag on top of a path a small target of its own.
                // A 1/5-radius allowance absorbs hand drift at crossings.
                const float score = distance + (part.point ? 0.f : .04f * best.radiusSquared);
                if (distance > best.radiusSquared || score >= best.score || !terrain.covers(best.sample, p))
                    continue;
                best.feature = part.feature;
                best.nearest = p;
                best.part = i;
                best.score = score;
            }
        }
    }

    // Only run on selection. The same saved vertices describe the line for
    // the renderer, picking and measurement, independent of table scale.
    struct Measurements {
        double length{};
        float low = INFINITY, high = -INFINITY;
    };
    optional<Measurements> measure(const MapHit& hit) const {
        if (hit.feature.kind != MapFeature::Path && hit.feature.kind != MapFeature::Annotation)
            return {};
        size_t first = hit.part;
        while (first && parts[first - 1].feature == hit.feature)
            --first;
        Measurements result;
        for (size_t i = first; i < parts.size() && parts[i].feature == hit.feature; ++i) {
            const auto& part = parts[i];
            if (part.point)
                continue;
            result.length += (part.b - part.a).planar();
            result.low = std::min({result.low, part.a.y, part.b.y});
            result.high = std::max({result.high, part.a.y, part.b.y});
        }
        if (result.low > result.high)
            return {};
        return result;
    }

    // Never stitch distinct saved paths, even if two have the same label.
    template <class Draw>
    void trace(const MapHit& hit, const InspectionCoverage& terrain, Draw draw) const {
        constexpr size_t neighbors = 96;
        const size_t first = hit.part > neighbors ? hit.part - neighbors : 0;
        const size_t end = std::min(parts.size(), hit.part + neighbors + 1);
        for (size_t i = first; i < end; ++i) {
            const auto& part = parts[i];
            if (part.feature == hit.feature && !part.point && terrain.covers(part.a, part.b))
                draw(part.a, part.b);
        }
    }

    template <class Draw> void each(Draw draw) const {
        for (auto& part : parts)
            draw(part.feature.record, part.a, part.b, part.point);
    }
};
} // namespace land
