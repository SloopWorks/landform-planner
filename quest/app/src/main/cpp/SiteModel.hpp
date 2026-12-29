#pragma once
#include "Gaussian.hpp"
#include <bit>
#include <cstring>
#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>

namespace land {
// The private point JSON uses centered east/up/south in metres. Gaussian
// captures have no physical units. Neither has a transform to a study.
struct SiteModel {
    struct Camera {
        V eye, forward;
        float seconds = -1;
        Matrix framing{};
    };
    float span{}, tableSigma{};
    int count{}, checks{}, views{}, total{};
    bool synthetic{}, gaussian{}, pointsOnly{}, pointsRequired{};
    std::string review;
    std::vector<Camera> cameras;
    int camera{}, start{};

    int skip() const { return cameras.size() > 500 ? 100 : 10; }

    float depthRange(float scale) const {
        // Camera distance < 5 spans, each point coordinate <= 1 span.
        // Leave room for tracked head motion and the tabletop offset.
        return 7.f * span * scale + 10.f;
    }

    Placement stop(V head, V forward, int delta) {
        int n = int(cameras.size());
        camera = (camera + delta + n) % n;
        auto& c = cameras.at(camera);
        // Keep the horizon level. Looking up or down is always up to the wearer.
        float yaw = std::atan2(forward.x, -forward.z);
        if (c.forward.planar() > .001f)
            yaw -= std::atan2(c.forward.x, -c.forward.z);
        return {c.eye, head, 1.f, yaw};
    }
};
struct SiteUpload {
    SiteModel model;
    // One buffer, little-endian float32 triples followed by normalized RGB bytes.
    std::vector<uint8_t> bytes;
    optional<GaussianData> gaussians;
};

// Decoding, including construction of the point fallback, runs off the XR thread.
// Keep bounds and camera validation in sync with shared/gaussian.ts.
inline bool decodeGaussian(std::string_view source, SiteUpload& output) {
    static_assert(std::endian::native == std::endian::little && sizeof(float) == 4);
    if (source.size() < 20 || source.size() > 18400020 || !source.starts_with("LFGAUSS1"))
        return false;
    uint32_t header[3];
    std::memcpy(header, source.data() + 8, sizeof(header));
    const auto [count, views, start] = header;
    if (!count || count > 500000 || !views || views > 5000 || start >= views ||
        source.size() != 20 + 80 * views + 36 * count)
        return false;
    auto& model = output.model;
    model.gaussian = true;
    model.span = 8; // Frame the subject, not outliers in the background.
    model.count = int(count);
    model.views = model.total = int(views);
    model.camera = model.start = int(start);
    for (uint32_t i = 0; i < views; ++i) {
        float c[20];
        std::memcpy(c, source.data() + 20 + i * 80, sizeof(c));
        for (float f : c)
            if (!(std::abs(f) < 1e6f))
                return false;
        V eye{c[0], c[1], c[2]}, right{c[3], c[4], c[5]}, top{c[6], c[7], c[8]}, back{c[9], c[10], c[11]};
        float width = c[16], height = c[17];
        if (std::abs(right.length() - 1) > .001f || std::abs(top.length() - 1) > .001f ||
            std::abs(back.length() - 1) > .001f || std::abs(dot(right, top)) > .001f ||
            (cross(right, top) - back).length() > .001f || width < 1 || height < 1 || width > 32768 ||
            height > 32768 || c[12] < .01f * width || c[12] > 100 * width || c[13] < .01f * height ||
            c[13] > 100 * height || c[14] <= 0 || c[14] >= width || c[15] <= 0 || c[15] >= height ||
            c[18] <= 0 || (c[19] != -1 && c[19] < 0))
            return false;
        if (i == start && ((eye - V{0, 0, 3.2f}).length() > .001f || std::abs(c[18] - 3.2f) > .001f ||
                           back.z < .999f || right.x < .999f))
            return false;
        // Keep some peripheral context, especially for narrow portrait
        // captures, then fade the edge in the selected camera's own frame.
        // This controls the aperture only. OpenXR still projects each eye.
        float sx = 2.f / std::clamp(height / width, 1.12f, 1.5f);
        float sy = 2.f / std::clamp(width / height, 1.12f, 1.5f);
        Matrix lens{{sx * c[12] / width, 0, 0, 0, 0, -sy * c[13] / height, 0, 0, sx * (.5f - c[14] / width),
                     sy * (.5f - c[15] / height), 0, -1, 0, 0, 0, 0}};
        model.cameras.push_back({eye, back * -1, c[19], lens * Matrix::view(eye, right, top, back)});
    }
    const char* positions = source.data() + 20 + 80 * views;
    output.bytes.resize(count * 15);
    std::memcpy(output.bytes.data(), positions, 12 * count);
    auto& data = output.gaussians.emplace();
    data.centers->reserve(count);
    std::vector<float> size(count);
    constexpr int row = GaussianData::row;
    data.texture.resize((count + row - 1) / row * row);
    for (uint32_t i = 0; i < count; ++i) {
        float xyz[3], f[12];
        uint16_t packed[12];
        std::memcpy(xyz, positions + i * 12, sizeof(xyz));
        for (auto a : xyz)
            if (!(std::abs(a) < 1e6f))
                return false;
        std::memcpy(packed, positions + count * 12 + i * 24, sizeof(packed));
        for (int j = 0; j < 12; ++j) {
            f[j] = halfFloat(packed[j]);
            if (!std::isfinite(f[j]) || (j >= 8 && std::abs(f[j]) > 40))
                return false;
        }
        float w = f[4], x = f[5], y = f[6], z = f[7];
        float norm = w * w + x * x + y * y + z * z;
        if (std::abs(norm - 1) > .003f || f[11] != 0)
            return false;
        // Covariance = (R S)(R S)^T with the WXYZ quaternion renormalized.
        // Clamp only for numerical stability outside the projection range.
        float k = 2 / norm;
        V s{std::exp(std::min(f[8], 12.f)), std::exp(std::min(f[9], 12.f)),
            std::exp(std::min(f[10], 12.f))};
        size[i] = s.length();
        V a{(1 - k * (y * y + z * z)) * s.x, k * (x * y - w * z) * s.y, k * (x * z + w * y) * s.z};
        V b{k * (x * y + w * z) * s.x, (1 - k * (x * x + z * z)) * s.y, k * (y * z - w * x) * s.z};
        V c{k * (x * z - w * y) * s.x, k * (y * z + w * x) * s.y, (1 - k * (x * x + y * y)) * s.z};
        uint8_t* rgb = output.bytes.data() + count * 12 + i * 3;
        for (int j = 0; j < 3; ++j)
            rgb[j] = uint8_t(std::lround(255 * std::clamp(.5 + .28209479177387814 * f[j + 1], 0., 1.)));
        V center{xyz[0], xyz[1], xyz[2]};
        data.centers->push_back(center);
        float alpha = 1.f / (1.f + std::exp(-std::clamp(f[0], -80.f, 80.f)));
        data.texture[i] = {center,       alpha,     dot(a, a),
                           dot(a, b),    dot(a, c), dot(b, b),
                           dot(b, c),    dot(c, c), float(256 * rgb[0] + rgb[1]),
                           float(rgb[2])};
    }
    // Typical footprint for this capture. Suppress unusually large background
    // splats on the miniature without changing visibility as the user zooms.
    auto threshold = size.begin() + count * 95 / 100;
    std::nth_element(size.begin(), threshold, size.end());
    model.tableSigma = *threshold;
    return true;
}

inline std::optional<SiteUpload> parseSite(const std::string& source) {
    using Json = nlohmann::json;
    try {
        if (source.starts_with("LFGAUSS1")) {
            SiteUpload view;
            if (!decodeGaussian(source, view))
                return {};
            return view;
        }
        if (source.empty() || source.size() > 6000000 || source.find('\0') != std::string::npos)
            return {};
        auto check = [](bool ok) {
            if (!ok)
                throw std::invalid_argument("Invalid site model");
        };
        // Bound container expansion before constructing a DOM from a local file.
        int events = 0;
        auto data = Json::parse(source, [&](int depth, Json::parse_event_t, Json&) {
            check(depth <= 4 && ++events <= 1024);
            return true;
        });
        check(data.is_object() && data.size() == 10 && data.at("demo").is_boolean());
        auto number = [&](const Json& item) {
            check(item.is_number());
            double x = item.get<double>();
            check(std::isfinite(x) && std::abs(x) <= 1e7);
            return x;
        };
        auto integer = [&](const char* key, int lo, int hi) {
            double x = number(data.at(key));
            check(x >= lo && x <= hi && std::floor(x) == x);
            return int(x);
        };
        SiteUpload result;
        auto& m = result.model;
        m.synthetic = data.at("demo");
        m.count = integer("count", 1, 240000);
        m.checks = integer("checks", 2, 32);
        m.total = integer("total", 5, 192);
        m.views = integer("views", 5, m.total);
        check(m.views * 5 >= m.total * 4);
        bool stereo = integer("dense", 0, 12 * 820 * 820) > 0;
        double span = number(data.at("span"));
        check(span >= 1e-6 && span <= 100000);
        m.span = float(span);
        const auto& maximum = data.at("maximum");
        check(maximum.is_array() && maximum.size() == 2);
        auto millimetres = [&](const Json& v) {
            double x = number(v);
            check(x >= 0 && x <= .3);
            return std::to_string(std::lround(x * 1000)) + " mm";
        };
        m.review = "Worst reported errors at " + std::to_string(m.checks) + " checks, " +
                   millimetres(maximum[0]) + " horizontal and " + millimetres(maximum[1]) + " vertical. ";
        m.review += !stereo || m.views < m.total ? "Revisit gaps with closer, overlapping photos."
                                                 : "Compare the same edge from different angles.";
        auto vector = [&](const Json& item, bool direction) {
            check(item.is_array() && item.size() == 3);
            double x = number(item.at(0)), y = number(item.at(1)), z = number(item.at(2));
            double length = std::hypot(x, y, z);
            check(direction ? std::abs(length - 1) < .001 : length < span * 5);
            return V{float(x), float(y), float(z)};
        };
        const auto& stations = data.at("stations");
        check(stations.is_array() && !stations.empty() && stations.size() <= size_t(std::min(48, m.views)));
        for (auto& c : stations) {
            check(c.is_object() && c.size() == 2);
            m.cameras.push_back({vector(c.at("eye"), false), vector(c.at("forward"), true)});
        }
        const auto& text = data.at("geometry").get_ref<const std::string&>();
        check(text.size() == 20u * m.count);
        // Every point contributes 15 bytes. Exact groups of four base64 digits,
        // no padding or whitespace, decode straight into the GPU upload.
        static constexpr auto alphabet = [] {
            std::array<int, 256> table{};
            table.fill(-1);
            for (int i = 0; i < 64; i++)
                table["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"[i]] = i;
            return table;
        }();
        result.bytes.reserve(15 * m.count);
        for (size_t i = 0; i < text.size(); i += 4) {
            uint32_t group = 0;
            for (size_t j = 0; j < 4; j++) {
                int digit = alphabet[uint8_t(text[i + j])];
                check(digit >= 0);
                group = (group << 6) | uint32_t(digit);
            }
            for (int shift : {16, 8, 0})
                result.bytes.push_back(uint8_t(group >> shift));
        }
        static_assert(std::endian::native == std::endian::little && sizeof(float) == 4);
        for (int i = 0; i < 3 * m.count; i++) {
            float value;
            std::memcpy(&value, result.bytes.data() + i * sizeof(float), sizeof(float));
            check(std::isfinite(value) && std::abs(value) <= span);
        }
        return result;
    } catch (const std::exception&) {
        // Do not report parse text, filenames, bytes or the user's coordinates.
        return {};
    }
}
} // namespace land
