#pragma once
#include "Spatial.hpp"
#include <nlohmann/json.hpp>
#include <string>

namespace land {
struct CoverVertex {
    V base, color;
    float lift{};
};
struct Crown {
    V base;
    float height, radius, cosine, sine, aspect;
};

// Loaded with the terrain on the background scene worker. Crown centers come from
// canopy cells and are representative clusters, never individual inventory records.
struct CoverModel {
    std::vector<Crown> crowns;
    std::vector<CoverVertex> blocks;
    static constexpr V leaf{.31f, .60f, .33f}, estimatedRoof{.81f, .86f, .89f}, mappedRoof{1, .94f, .78f};
    int treeCount{}, buildingCount{}, estimatedCount{};
    bool treesVisible{}, buildingsVisible{};
    std::string note;

    static const std::vector<CoverVertex>& tree() {
        static const auto geometry = [] {
            std::vector<CoverVertex> mesh;
            auto ring = [](int i, int n, float y, float radius, float phase = 0) {
                float a = phase + 2 * pi * i / n;
                return V{radius * std::cos(a), y, radius * std::sin(a)};
            };
            auto face = [&](V a, V b, V c, V color) {
                for (V p : {a, b, c})
                    mesh.push_back({p, color});
            };
            const V wood{.41f, .29f, .17f};
            for (int i = 0; i < 6; ++i) {
                const V a = ring(i, 6, .51f, 1), b = ring(i + 1, 6, .51f, 1);
                const V c = ring(i, 6, .78f, .82f, .52f), d = ring(i + 1, 6, .78f, .82f, .52f);
                float side = -.17f * a.x - .1f * a.z;
                face({.03f, .26f, 0}, a, b, leaf * (.57f + side));
                face(a, b, c, leaf * (.77f + side));
                face(c, d, b, leaf * (.96f + side));
                face({.05f, 1, .08f}, c, d, leaf * (1.16f + side));
            }
            for (int i = 0; i < 4; ++i) {
                const V a = ring(i, 4, 0, .09f), b = ring(i + 1, 4, 0, .09f);
                const V c = ring(i, 4, .4f, .05f), d = ring(i + 1, 4, .4f, .05f);
                face(a, b, c, wood * (.7f + .09f * i));
                face(c, d, b, wood * (.7f + .09f * i));
            }
            return mesh;
        }();
        return geometry;
    }

    void load(const nlohmann::json& scene, const Terrain& terrain) {
        *this = {};
        if (!scene.contains("cover") || terrain.indices.empty())
            return;
        const auto& cover = scene.at("cover");
        const int cols = scene.at("cols"), rows = scene.at("rows");
        const V end = terrain.vertices.back().point;
        // Use the same NW-SE diagonal as Terrain::build, including its four-corner hole rule.
        auto ground = [&](float x, float z) -> optional<V> {
            float q = std::clamp(x / end.x, 0.f, 1.f) * (cols - 1);
            float r = std::clamp(z / end.z, 0.f, 1.f) * (rows - 1);
            int col = std::min(int(q), cols - 2), row = std::min(int(r), rows - 2);
            auto height = [&](int i) { return terrain.vertices[row * cols + col + i].point.y; };
            float a = height(0), b = height(1), c = height(cols), d = height(cols + 1);
            if (!std::isfinite(a + b + c + d))
                return {};
            float u = q - col, v = r - row;
            float y = u > v ? a + u * (b - a) + v * (d - b) : a + v * (c - a) + u * (d - c);
            return V{x, y, z};
        };
        for (const auto& t : cover.at("crowns")) {
            if (auto base = ground(t.at(0), t.at(1))) {
                float angle = t.at(4);
                crowns.push_back({*base, t.at(2), t.at(3), std::cos(angle), std::sin(angle), t.at(5)});
            }
        }
        treeCount = int(crowns.size());
        treesVisible = treeCount > 0;
        if (treeCount)
            note = cover.at("source") == "lidar" ? "LiDAR canopy clusters" : "Mapped canopy clusters";

        for (const auto& part : cover.at("buildings")) {
            std::vector<V> points;
            float bottom = INFINITY, top = -INFINITY;
            for (const auto& xy : part.at("points")) {
                auto p = ground(xy.at(0), xy.at(1));
                if (!p)
                    break;
                points.push_back(*p);
                bottom = std::min(bottom, p->y - .5f);
                top = std::max(top, p->y);
            }
            if (points.size() != part.at("points").size())
                continue;
            const float lift = part.at("height");
            bool approximate = part.at("estimated");
            estimatedCount += approximate;
            const V color = approximate ? estimatedRoof : mappedRoof;
            auto vertex = [&](size_t i, bool roof, float light) {
                V p = points.at(i);
                p.y = roof ? top : bottom;
                blocks.push_back({p, color * light, roof ? lift : 0.f});
            };
            for (const auto& f : part.at("faces"))
                vertex(f, true, 1);
            // Ring ends preserve courtyards. Never join different exterior or interior walls.
            size_t begin = 0;
            for (const auto& stop : part.at("ends")) {
                size_t end = stop;
                for (size_t i = begin; i < end; ++i) {
                    size_t k = i + 1 == end ? begin : i + 1;
                    V edge = (points.at(k) - points.at(i)).flat();
                    float light = .71f + .24f * (.59f * edge.x - .81f * edge.z);
                    vertex(i, false, light * .81f);
                    vertex(k, false, light * .81f);
                    vertex(i, true, light);
                    vertex(k, false, light * .81f);
                    vertex(k, true, light);
                    vertex(i, true, light);
                }
                begin = end;
            }
            ++buildingCount;
        }
        buildingsVisible = buildingCount > 0;
        if (buildingCount) {
            if (!note.empty())
                note += " · ";
            if (!estimatedCount)
                note += "Mapped roof heights";
            else if (estimatedCount == buildingCount)
                note += "Estimated roof heights";
            else
                note += "Mapped and estimated roof heights";
        }
    }
};
} // namespace land
