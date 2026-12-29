#pragma once
#include "Spatial.hpp"
#include <bit>
#include <cstring>
#include <memory>
#include <string_view>

namespace land {
// Private LFGAUSS1 appearance data. Coordinates are relative, without a
// physical scale. Only the independent survey surface may drive tools.
struct GaussianData {
    static constexpr int row = 512;
    // Three RGBA32F texels per splat. RG packed into an exact 16-bit integer.
    struct Splat {
        V center;
        float alpha, xx, xy, xz, yy, yz, zz, rg, blue;
    };
    static_assert(sizeof(Splat) == 12 * sizeof(float));
    std::vector<Splat> texture;
    // Sort workers need only immutable centers, never GPU state or color.
    std::shared_ptr<std::vector<V>> centers = std::make_shared<std::vector<V>>();
};

inline float halfFloat(uint16_t bits) {
    int exponent = (bits >> 10) & 31, fraction = bits & 1023;
    if (exponent == 31)
        return std::numeric_limits<float>::quiet_NaN();
    float value = exponent == 0 ? fraction * 0x1p-24f
                                : std::bit_cast<float>(uint32_t((exponent + 112) << 23 | fraction << 13));
    return bits & 32768 ? -value : value;
}

struct GaussianOrder {
    std::shared_ptr<const std::vector<V>> centers;
    V forward;
    int stride;
    std::vector<uint32_t> ids;

    // Translation cancels in pairwise depth comparisons. One stable radix sort
    // in local view direction serves both eyes. Ignore 10 low mantissa bits.
    void sort() {
        struct Item {
            uint32_t key, id;
        };
        std::array<uint32_t, 2048> lo{}, hi{};
        std::vector<Item> input;
        input.reserve((centers->size() + stride - 1) / stride);
        for (uint32_t i = 0; i < centers->size(); i += stride) {
            uint32_t bits = std::bit_cast<uint32_t>(dot((*centers)[i], forward));
            uint32_t key = (bits & 0x80000000u ? bits : bits ^ 0x7fffffffu) >> 10;
            ++lo[key & 2047];
            ++hi[key >> 11];
            input.push_back({key, i});
        }
        for (auto* histogram : {&lo, &hi}) {
            uint32_t cursor = 0;
            for (auto& n : *histogram) {
                auto count = n;
                n = cursor;
                cursor += count;
            }
        }
        std::vector<Item> pass(input.size());
        ids.resize(input.size());
        for (auto item : input)
            pass[lo[item.key & 2047]++] = item;
        for (auto item : pass)
            ids[hi[item.key >> 11]++] = item.id;
    }
};

struct GaussianQuality {
    int stride = 1;
    float stable = 0;
    int late = 0;
    void start(int count) {
        *this = {};
        while (count > 125000 * stride)
            stride *= 2;
    }
    // Only react to sustained pressure. OpenXR's nominal period alone doesn't
    // show dropped frames. Measure the gaps between predicted display times.
    void sample(float elapsed, float period, int count) {
        if (elapsed <= 0 || elapsed > .25f)
            return;
        if (elapsed > 1.5f * period) {
            stable = 0;
            if (++late >= 3) {
                late = 0;
                if (count > 32000 * stride)
                    stride *= 2;
            }
        } else {
            stable += elapsed;
            if (stable >= .5f)
                late = 0;
            if (stable >= 2.f && stride > 1) {
                stride /= 2;
                stable = 0;
            }
        }
    }
};
} // namespace land
