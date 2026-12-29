#pragma once
#include <algorithm>
#include <cstdint>
#include <array>
#include <cmath>
#include <limits>
#include <optional>
#include <vector>

namespace land {
constexpr float metres = 0.3048f;
constexpr float pi = 3.14159265f;
using std::optional;

// Scene space is east, up, south in feet. Only the transport uses east, south, elevation.
// OpenXR and every interaction use right-handed metres with Y up.
struct V {
    float x{}, y{}, z{};
    V operator+(V b) const { return {x + b.x, y + b.y, z + b.z}; }
    V operator-(V b) const { return {x - b.x, y - b.y, z - b.z}; }
    V operator*(float f) const { return {x * f, y * f, z * f}; }
    float length() const { return std::sqrt(x * x + y * y + z * z); }
    float planar() const { return std::hypot(x, z); }
    V unit() const {
        float len = length();
        return len > 1e-7f ? *this * (1.f / len) : V{};
    }
    V flat() const { return V{x, 0, z}.unit(); }
    V spin(float a) const {
        auto c = std::cos(a), s = std::sin(a);
        return {x * c - z * s, y, x * s + z * c};
    }
};
inline V cross(V a, V b) {
    return {a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x};
}
inline float dot(V a, V b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}
constexpr V up{0, 1, 0};
struct Segment {
    V start, end, color;
    float width;
};
struct Ray {
    V start, dir;
    V at(float t) const { return start + dir * t; }
    optional<V> plane(float y, float reach = 15.f) const {
        if (dir.y >= -0.05f)
            return {};
        float t = (y - start.y) / dir.y;
        if (t < .1f || t > reach)
            return {};
        return at(t);
    }
};

struct Matrix {
    std::array<float, 16> m{};
    Matrix operator*(const Matrix& b) const {
        Matrix c;
        for (int i = 0; i < 4; i++)
            for (int j = 0; j < 4; j++)
                for (int k = 0; k < 4; k++)
                    c.m[i + j * 4] += m[i + k * 4] * b.m[k + j * 4];
        return c;
    }
    static Matrix view(V eye, V right, V top, V back) {
        return {{right.x, top.x, back.x, 0, right.y, top.y, back.y, 0, right.z, top.z, back.z, 0,
                 -dot(right, eye), -dot(top, eye), -dot(back, eye), 1}};
    }
    static Matrix projection(float left, float right, float down, float top, float near = .046f,
                             float far = 2000.f) {
        float l = std::tan(left), r = std::tan(right), d = std::tan(down), u = std::tan(top);
        return {{2 / (r - l), 0, 0, 0, 0, 2 / (u - d), 0, 0, (r + l) / (r - l), (u + d) / (u - d),
                 -(far + near) / (far - near), -1, 0, 0, -2 * far * near / (far - near), 0}};
    }
};
struct Placement {
    V origin, anchor;
    float scale = 1.f, yaw = 0.f, exaggeration = 1.f;
    V offset(V p) const {
        p.y *= exaggeration;
        return p.spin(yaw) * scale;
    }
    V world(V p) const { return anchor + offset(p - origin); }
    V local(V p) const {
        auto q = (p - anchor).spin(-yaw) * (1 / scale);
        q.y /= exaggeration;
        return origin + q;
    }
    Ray local(Ray ray) const {
        V d = ray.dir.spin(-yaw) * (1 / scale);
        d.y /= exaggeration;
        return {local(ray.start), d};
    }
    Matrix transform() const {
        auto x = offset({1, 0, 0}), y = offset(up), z = offset({0, 0, 1}), o = world({});
        return {{x.x, x.y, x.z, 0, y.x, y.y, y.z, 0, z.x, z.y, z.z, 0, o.x, o.y, o.z, 1}};
    }
};

inline optional<Placement> align(V a, V b, V realA, V realB) {
    auto v = b - a, u = realB - realA;
    // B's vertical coordinate comes from the DEM. Only horizontal spacing is independently checked.
    float len = v.planar() * metres;
    if (len < 3 || std::abs(u.planar() - len) > std::clamp(len * .03f, .25f, .65f))
        return {};
    return Placement{a, realA, metres, std::atan2(u.z, u.x) - std::atan2(v.z, v.x)};
}

struct TerrainVertex {
    V point;
    float u, v;
    V normal;
};
struct Terrain {
    // Contiguous ranges into the same index buffer sent to GLES. A ray can
    // discard a whole patch without inspecting its individual triangles.
    struct Patch {
        size_t begin, end;
        V low, high;
        bool overlaps(Ray ray, float far) const {
            float near = 0;
            auto axis = [&](float p, float d, float a, float b) {
                if (d == 0)
                    return p >= a && p <= b;
                float enter = (a - p) / d, exit = (b - p) / d;
                if (enter > exit)
                    std::swap(enter, exit);
                near = std::max(near, enter);
                far = std::min(far, exit);
                return near <= far;
            };
            return axis(ray.start.x, ray.dir.x, low.x, high.x) &&
                   axis(ray.start.z, ray.dir.z, low.z, high.z) &&
                   axis(ray.start.y, ray.dir.y, low.y, high.y);
        }
    };
    std::vector<Patch> patches;
    std::vector<TerrainVertex> vertices;
    std::vector<uint16_t> indices;
    int columns{}, rowCount{};
    V center;
    float span = 1.f, highest = 0;
    // Misses stay empty. A single missing corner breaks a cell and leaves a visible hole.
    void build(const std::vector<float>& heights, int cols, int rows, float width, float height) {
        vertices.clear();
        indices.clear();
        patches.clear();
        if (cols < 2 || rows < 2 || cols > 253 || rows > 253 || !(width > 0 && height > 0) ||
            heights.size() != size_t(cols * rows))
            return;
        columns = cols;
        rowCount = rows;
        span = std::max(width, height);
        vertices.reserve(heights.size());
        indices.reserve(6 * heights.size());
        const float dx = width / (cols - 1), dz = height / (rows - 1);
        if (!(dx > 0 && dz > 0))
            return;
        float minY = INFINITY, maxY = -INFINITY;
        for (int row = 0; row < rows; row++)
            for (int col = 0; col < cols; col++) {
                const int n = col + row * cols;
                const V point{col * dx, heights[n], row * dz};
                vertices.push_back({point, point.x / width, point.z / height, {}});
                if (!std::isfinite(point.y))
                    continue;
                minY = std::min(minY, point.y);
                maxY = std::max(maxY, point.y);
            }
        constexpr int stride = 12;
        for (int y = 1; y < rows; y += stride)
            for (int x = 1; x < cols; x += stride) {
                int lastRow = std::min(y + stride, rows), lastCol = std::min(x + stride, cols);
                Patch patch{indices.size(),
                            0,
                            {(x - 1) * dx, INFINITY, (y - 1) * dz},
                            {(lastCol - 1) * dx, -INFINITY, (lastRow - 1) * dz}};
                auto face = [&](int a, int b, int c) {
                    auto p = vertices[a].point;
                    V normal = cross(vertices[b].point - p, vertices[c].point - p);
                    for (int i : {a, b, c}) {
                        patch.low.y = std::min(patch.low.y, heights[i]);
                        patch.high.y = std::max(patch.high.y, heights[i]);
                        vertices[i].normal = vertices[i].normal + normal;
                        indices.push_back(uint16_t(i));
                    }
                };
                for (int row = y; row < lastRow; row++)
                    for (int col = x; col < lastCol; col++) {
                        const int n = col + row * cols;
                        if (!std::isfinite(heights[n]) || !std::isfinite(heights[n - 1]) ||
                            !std::isfinite(heights[n - cols]) || !std::isfinite(heights[n - cols - 1]))
                            continue;
                        face(n - cols - 1, n - 1, n);
                        face(n - cols - 1, n, n - cols);
                    }
                patch.end = indices.size();
                if (patch.end > patch.begin)
                    patches.push_back(patch);
            }
        for (auto& v : vertices)
            v.normal = v.normal.unit();
        if (!indices.empty()) {
            center = {width / 2, (minY + maxY) * .5f, height / 2};
            highest = maxY;
        }
    }

    // Both water reaches and team marks follow the rendered mesh. Include
    // every crossed vertical, horizontal and NW–SE diagonal grid line.
    void crossings(V start, V finish, std::vector<float>& cuts) const {
        auto grid = [&](V p) {
            const V end = vertices.back().point;
            return V{std::clamp(p.x / end.x, 0.f, 1.f) * (columns - 1), 0,
                     std::clamp(p.z / end.z, 0.f, 1.f) * (rowCount - 1)};
        };
        auto crossLines = [&](float a, float b) {
            for (float i = std::floor(std::min(a, b)) + 1; i < std::max(a, b); ++i)
                cuts.push_back((i - a) / (b - a));
        };
        V a = grid(start), b = grid(finish);
        cuts = {1.f};
        crossLines(a.x, b.x);
        crossLines(a.z, b.z);
        crossLines(a.x - a.z, b.x - b.z);
    }

    // Sample the displayed triangles, including their four-corner hole rule.
    // Never substitute a missing height, even on a cell edge.
    optional<V> ground(float x, float z) const {
        if (indices.empty())
            return {};
        const auto& end = vertices.back().point;
        const int cols = columns, rows = rowCount;
        float q = std::clamp(x / end.x, 0.f, 1.f) * (cols - 1);
        float r = std::clamp(z / end.z, 0.f, 1.f) * (rows - 1);
        int col = std::min(int(q), cols - 2), row = std::min(int(r), rows - 2);
        auto height = [&](int i) { return vertices[row * cols + col + i].point.y; };
        float a = height(0), b = height(1), c = height(cols), d = height(cols + 1);
        if (!std::isfinite(a + b + c + d))
            return {};
        float u = q - col, v = r - row;
        float y = u > v ? a + u * (b - a) + v * (d - b) : a + v * (c - a) + u * (d - c);
        return V{x, y, z};
    }

    // Test precisely the triangles we draw, so a controller edit stays on the displayed DEM.
    optional<V> intersect(Ray ray) const {
        float best = INFINITY;
        for (const auto& patch : patches) {
            if (!patch.overlaps(ray, best))
                continue;
            for (size_t i = patch.begin; i < patch.end; i += 3) {
                V a = vertices[indices[i]].point;
                V edge1 = vertices[indices[i + 1]].point - a, edge2 = vertices[indices[i + 2]].point - a;
                V h = cross(ray.dir, edge2);
                float det = dot(edge1, h);
                if (std::abs(det) < 1e-8f)
                    continue;
                V s = ray.start - a;
                float u = dot(s, h) / det;
                // Both triangles of a drawable cell share its NW–SE diagonal.
                // A ray exactly on it can round just outside both halves.
                // Tolerate that seam only, never a cell edge next to a gap.
                const bool firstHalf = i % 6 == 0;
                if (u < (firstHalf ? -1e-6f : 0.f) || u > 1)
                    continue;
                V q = cross(s, edge1);
                float v = dot(ray.dir, q) / det;
                if (v < (firstHalf ? 0.f : -1e-6f) || u + v > 1)
                    continue;
                float t = dot(edge2, q) / det;
                if (t > 0 && t < best)
                    best = t;
            }
        }
        if (std::isfinite(best))
            return ray.at(best);
        return {};
    }
};
struct Quad {
    V center, right, top;
    // Include off-panel coordinates so a missed ray ends at the same depth.
    optional<V> project(Ray r) const {
        auto n = cross(right, top).unit();
        float d = dot(n, r.dir);
        if (d >= -.01f)
            return {};
        float t = dot(n, center - r.start) / d;
        if (t < .04f)
            return {};
        V p = r.at(t) - center;
        float u = .5f + dot(p, right) / dot(right, right), v = .5f - dot(p, top) / dot(top, top);
        return V{u, v, t};
    }
    optional<V> target(Ray r) const {
        auto p = project(r);
        if (!p || p->x < 0 || p->x > 1 || p->y < 0 || p->y > 1)
            return {};
        return p;
    }
};
// Logical pixels, also sent to Android for painting. A single layout keeps
// ray targets and visuals together for both Touch and hand tracking.
struct Rect {
    int x, y, w, h;
    bool contains(int a, int b) const { return a >= x && a < x + w && b >= y && b < y + h; }
};
struct HudPixels {
    int w, h;
    bool covers(Rect box, V uv, int margin = 0) const {
        Rect expanded{box.x - margin, box.y - margin, box.w + 2 * margin, box.h + 2 * margin};
        return expanded.contains(int(uv.x * w), int(uv.y * h));
    }
};
inline constexpr HudPixels panelPixels{1152, 804}, stripPixels{1716, 144}, legendPixels{800, 404};
// Shared handles let all three surfaces use the same drag logic.
enum LayoutControl { MovePanel = 31, SizePanel, ResetLayout, ToggleLegend };
inline Rect control(int key) {
    if (key >= 10 && key < 16)
        return {32 + (key - 10) * 183, 140, 173, 80};
    if (key >= 20 && key < 26)
        return {32 + (key - 20) % 2 * 550, 242 + (key - 20) / 2 * 106, 538, 94};
    if (key == 26 || key == 27)
        return {866 + (key - 26) * 132, 580, 122, 92};
    if (key >= 28 && key <= 30)
        return {662 + (key - 28) * 154, 31, 146, 82};
    if (key == MovePanel)
        return {32, 699, 170, 82};
    if (key == SizePanel)
        return {950, 699, 170, 82};
    if (key == ResetLayout)
        return {700, 699, 232, 82};
    if (key == ToggleLegend)
        return {224, 699, 456, 82};
    return {};
}
inline int buttonAt(V uv) {
    for (int k = 10; k <= ToggleLegend; ++k)
        if (panelPixels.covers(control(k), uv))
            return k;
    return -1;
}
inline Rect dockControl(int key) {
    if (key == 0)
        return {14, 14, 144, 116};
    if (key == 1)
        return {1206, 14, 152, 116};
    if (key == 2)
        return {1080, 14, 112, 116};
    if (key == MovePanel)
        return {172, 14, 150, 116};
    if (key == ToggleLegend)
        return {1372, 14, 166, 116};
    if (key == SizePanel)
        return {1552, 14, 150, 116};
    return {};
}
inline constexpr std::array<int, 6> stripKeys{0, 1, 2, MovePanel, SizePanel, ToggleLegend};
inline int dockAt(V uv) {
    for (int k : stripKeys)
        if (stripPixels.covers(dockControl(k), uv))
            return k;
    return -1;
}
inline constexpr std::array<int, 5> legendKeys{MovePanel, 26, 27, ToggleLegend, SizePanel};
inline Rect legendControl(int key) {
    switch (key) {
    case MovePanel: return {16, 14, 144, 82};
    case 26: return {174, 14, 92, 82};
    case 27: return {280, 14, 92, 82};
    case ToggleLegend: return {386, 14, 240, 82};
    case SizePanel: return {640, 14, 144, 82};
    default: return {};
    }
}
inline int legendAt(V uv) {
    for (int k : legendKeys)
        if (legendPixels.covers(legendControl(k), uv))
            return k;
    return -1;
}
inline bool legendEnabled(int key, bool paged) {
    return key == ToggleLegend || key == MovePanel || key == SizePanel || (paged && (key == 26 || key == 27));
}
} // namespace land
