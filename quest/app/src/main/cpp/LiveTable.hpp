#pragma once
#include "ProjectLayers.hpp"
#include "Spatial.hpp"
#include <string>
#include <vector>

namespace land {

// Session-only state. All positions are survey feet. The local origin offset, room anchor,
// eye pose and floor calibration never enter the command channel.
struct LiveTable {
    using Json = nlohmann::json;
    std::string self, presenter, epoch, name;
    int64_t roster{};
    bool following{}, preview{}, stopping{}, resendPoint{};
    float north{}, wait{}, keepSketch{};
    Json lastView, lastSketch, lastPoint;
    optional<std::vector<std::string>> localHidden;
    struct View {
        float x, y, yaw, zoom, relief;
        std::vector<std::string> hidden;
    };
    optional<View> target;

    bool connected() const { return !self.empty(); }
    bool presenting() const { return connected() && presenter == self && !stopping; }
    Json command(const char* type) const {
        return {{"op", "live"}, {"self", self}, {"epoch", epoch}, {"type", type}};
    }

    void update(const Json& next) {
        auto id = next.value("self", ""), round = next.value("epoch", "");
        auto lead = next.value("presenter", "");
        auto members = next.value("roster", int64_t{});
        if (self != id || round != epoch || presenter != lead || members != roster) {
            lastView = nullptr;
            resendPoint = !lastPoint.is_null();
            wait = keepSketch = 0;
        }
        if (self != id) {
            preview = resendPoint = false;
            lastPoint = lastSketch = nullptr;
        }
        if (self != id || round != epoch || presenter != lead)
            following = stopping = false;
        self = id;
        presenter = lead;
        epoch = round;
        name = next.value("name", "");
        roster = members;
        target.reset();
        if (connected() && !presenter.empty() && !presenting() && next.contains("view")) {
            const auto& v = next.at("view");
            target = View{v.at("x"), v.at("y"), v.at("yaw"), v.at("zoom"), v.at("relief"),
                          v.at("hidden").get<std::vector<std::string>>()};
        }
    }

    Json view(const Placement& p, const Terrain& terrain, const ProjectLayers& layers) const {
        const auto max = terrain.vertices.back().point;
        return {{"x", std::clamp(p.origin.x, 0.f, max.x)}, {"y", std::clamp(p.origin.z, 0.f, max.z)},
                {"yaw", std::remainder((north - p.yaw) * 180.f / pi, 360.f)},
                {"zoom", std::clamp(p.scale * terrain.span / 1.35f, .25f, 8.f)},
                {"relief", std::clamp(p.exaggeration, .5f, 5.f)}, {"hidden", layers.hidden()}};
    }

    void smooth(Placement& p, float dt, const Terrain& terrain) const {
        if (!following || !target)
            return;
        const auto& v = *target;
        const float t = 1.f - std::exp(-24.f * dt);
        p.origin.x += (v.x - p.origin.x) * t;
        p.origin.z += (v.y - p.origin.z) * t;
        auto ground = terrain.ground(v.x, v.y);
        p.origin.y += ((ground ? ground->y : terrain.center.y) - p.origin.y) * t;
        p.yaw += std::remainder(north - v.yaw * pi / 180.f - p.yaw, 2.f * pi) * t;
        p.scale += (v.zoom * 1.35f / terrain.span - p.scale) * t;
        p.exaggeration += (v.relief - p.exaggeration) * t;
    }
};
} // namespace land
