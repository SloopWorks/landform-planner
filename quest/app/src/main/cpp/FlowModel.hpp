#pragma once
#include "Inspection.hpp"
#include <span>
#include <string>

namespace land {
// The browser supplies ordered channels and their evidence labels. No routing,
// accumulation or gap interpolation takes place on the headset.
struct FlowStrip {
    V start, end;           // Draped on the triangles used for picking in VR.
    V tint;                 // Includes the saved pale-blue incomplete catchment style.
    float from, to, reach;  // Horizontal feet along a single continuous reach.
    float sourceA, sourceB; // Original heights for advisory field alignment.
};
struct FlowModel {
    static constexpr size_t intervalBudget = 90000;
    struct Reach {
        std::string label;
        float length, change;
        size_t first;
        std::vector<std::array<float, 2>> profile;
    };
    struct Pick {
        int reach;
        V ground, direction;
        float station;
    };
    std::vector<FlowStrip> strips;
    std::vector<Reach> reaches;
    optional<Pick> pick;
    int layer = -1;
    float phase = 0, rate = 1;
    bool playing = true, clipped = false;

    // Stop the clock on hidden layers and between scenes. A single phase is
    // advanced per OpenXR frame and shared by both eyes.
    void tick(float dt) {
        if (playing)
            phase = std::fmod(phase + dt * rate * .52f, 1.f);
    }

    // Stops stay on one continuous visible fragment. Never extrapolate to
    // the next path or send the wearer through an omitted section.
    V point(int id, float station) const {
        auto first = strips.begin() + reaches[id].first;
        auto last = id + 1 == int(reaches.size()) ? strips.end() : strips.begin() + reaches[id + 1].first;
        auto it = std::lower_bound(first, last, station,
                                   [](const FlowStrip& strip, float target) { return strip.to < target; });
        if (it == last)
            return (last - 1)->end;
        float t = (station - it->from) / std::max(it->to - it->from, 1e-7f);
        return it->start + (it->end - it->start) * std::clamp(t, 0.f, 1.f);
    }
    float nextStop() const {
        float length = reaches[pick->reach].length;
        float step = length / std::clamp(std::ceil(length / 40.f), 1.f, 5.f);
        return pick->station + step < length - 4.f ? pick->station + step : 0.f;
    }
    V face(bool advance) {
        if (advance) {
            pick->station = nextStop();
            pick->ground = point(pick->reach, pick->station);
        }
        V target = point(pick->reach, pick->station + 28.f);
        V direction = target - pick->ground;
        if (direction.planar() > .01f)
            pick->direction = direction.flat();
        return pick->direction;
    }

    // Called only on an explicit selection. Never search the network per eye or frame.
    bool select(V at, float radius, const InspectionCoverage& coverage = {}, int onlyReach = -1) {
        optional<Pick> hit;
        for (const auto& strip : strips) {
            if (onlyReach >= 0 && int(strip.reach) != onlyReach)
                continue;
            V v = strip.end - strip.start, delta = at - strip.start;
            float d2 = v.x * v.x + v.z * v.z;
            if (d2 < 1e-12f)
                continue;
            float t = std::clamp((delta.x * v.x + delta.z * v.z) / d2, 0.f, 1.f);
            V foot = strip.start + v * t;
            float d = (at - foot).planar();
            if (d < radius && coverage.covers(at, foot)) {
                radius = d;
                hit = Pick{int(strip.reach), foot, v.flat(), strip.from + t * (strip.to - strip.from)};
            }
        }
        if (hit)
            pick = hit;
        return hit.has_value();
    }

    // Keep actual saved vertices. Preserve high and low points in each
    // horizontal bin and both endpoints of every visible fragment.
    void finishProfiles() {
        constexpr int bins = 48;
        for (auto& reach : reaches) {
            auto& samples = reach.profile;
            if (samples.size() <= 2 * bins + 2)
                continue;
            auto original = std::move(samples);
            samples.clear();
            samples.push_back(original.front());
            auto i = original.begin() + 1;
            for (int k = 1; k <= bins; ++k) {
                auto first = i;
                while (i != original.end() - 1 && (*i)[0] <= reach.length * k / bins)
                    ++i;
                if (first == i)
                    continue;
                auto [low, high] =
                    std::minmax_element(first, i, [](auto& a, auto& b) { return a[1] < b[1]; });
                samples.push_back(*std::min(low, high));
                if (low != high)
                    samples.push_back(*std::max(low, high));
            }
            samples.push_back(original.back());
        }
    }

    // Split only for display, at each crossed grid line and NW-SE diagonal.
    // A saved segment meeting an unsupported cell is omitted as a whole. A new
    // reach starts after it, so lengths and changes never span a display gap.
    void add(std::span<const Segment> path, const std::string& label, const Terrain& terrain) {
        if (terrain.indices.empty() || work > intervalBudget)
            return;
        bool split = true;
        float sourceStart = 0;
        std::vector<float> cuts;
        for (const auto& line : path) {
            V v = line.end - line.start;
            float length = v.planar();
            if (length < 1e-6f)
                continue;
            terrain.crossings(line.start, line.end, cuts);
            // Bound tessellation even for an adversarial scene of very long zigzags.
            if ((work += cuts.size()) > intervalBudget) {
                clipped = true;
                return;
            }
            std::sort(cuts.begin(), cuts.end());
            auto start = terrain.ground(line.start.x, line.start.z);
            size_t first = strips.size();
            float station = split ? 0.f : reaches.back().length;
            float id = float(reaches.size()) - (split ? 0.f : 1.f);
            float prev = 0;
            for (float t : cuts) {
                if (t <= prev)
                    continue;
                V mid = line.start + v * ((prev + t) * .5f);
                V p = t == 1.f ? line.end : line.start + v * t;
                auto next = terrain.ground(p.x, p.z);
                if (!start || !next || !terrain.ground(mid.x, mid.z)) {
                    strips.resize(first);
                    clipped = split = true;
                    break;
                }
                strips.push_back({*start, *next, line.color, station + length * prev, station + length * t,
                                  id, line.start.y + v.y * prev, p.y});
                prev = t;
                start = next;
            }
            if (strips.size() == first)
                continue;
            if (split) {
                sourceStart = line.start.y;
                reaches.push_back(
                    {label.empty() ? "Modeled runoff" : label, 0, 0, first, {{0, sourceStart}}});
                split = false;
            }
            reaches.back().length = station + length;
            reaches.back().change = line.end.y - sourceStart;
            reaches.back().profile.push_back({station + length, line.end.y});
        }
    }

  private:
    size_t work = 0;
};
} // namespace land
