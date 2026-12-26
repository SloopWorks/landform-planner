#pragma once
#include "Bridge.hpp"
#include <future>

namespace land {
constexpr const char* surfaceVS = R"(
layout(location=0) in vec3 position;
layout(location=1) in vec3 uvLight;
uniform mat4 view;
out vec3 samplePoint;
void main(){
  samplePoint=uvLight;
  gl_Position=view*vec4(position,1.0);
})";
constexpr const char* panelVS = R"(
uniform vec3 center;
uniform vec3 side;
uniform vec3 top;
uniform mat4 view;
out vec3 samplePoint;
void main(){
  vec2 uv=vec2(float(gl_VertexID&1),float(gl_VertexID>>1));
  samplePoint=vec3(uv,1);
  gl_Position=view*vec4(center+side*(uv.x-.5)+top*(.5-uv.y),1.0);
})";
constexpr const char* paintFS = R"(
precision highp float;
in vec3 samplePoint;
uniform sampler2D art;
uniform bool useImage;
out vec4 pixel;
void main(){
  vec4 c=useImage ? texture(art,samplePoint.xy) : vec4(.37,.57,.44,1);
  pixel=vec4(encode(c.rgb*samplePoint.z),c.a);
})";
// One screen-space strip per segment. Clip before dividing by W when walking across a line.
constexpr const char* lineVS = R"(
layout(location=0) in vec3 startPt;
layout(location=1) in vec3 endPt;
layout(location=2) in vec4 tint;
uniform mat4 view;
uniform vec2 screen;
out vec3 color;
void main(){
  color=tint.rgb;
  vec4 a=view*vec4(startPt,1), b=view*vec4(endPt,1);
  if (max(a.w,b.w)<.045) {gl_Position=vec4(2,2,2,1);return;}
  if (a.w<.045) a=mix(a,b,(.045-a.w)/(b.w-a.w));
  if (b.w<.045) b=mix(b,a,(.045-b.w)/(a.w-b.w));
  vec2 dir=(b.xy/b.w-a.xy/a.w)*screen;
  dir=dir/max(.0001,length(dir));
  vec4 p=(gl_VertexID&1)==0?a:b;
  p.xy += vec2(-dir.y,dir.x) * (gl_VertexID<2?-1.:1.) * tint.a*p.w/screen;
  p.z -= 0.0002*p.w;
  gl_Position=p;
})";
constexpr const char* lineFS = R"(
precision highp float;
in vec3 color;
out vec4 pixel;
void main(){pixel=vec4(encode(color),1);}
)";
struct Program {
    GLuint id{};
    void init(const char* vs, const char* fs, bool srgb) {
        auto compile = [&](GLenum kind, const char* src) {
            GLuint shader = glCreateShader(kind);
            const char* source[] = {"#version 300 es\nprecision highp float;\n",
                                    srgb ? "vec3 encode(vec3 v){return pow(max(v,vec3(0)),vec3(2.2));}\n"
                                         : "vec3 encode(vec3 v){return v;}\n",
                                    src};
            glShaderSource(shader, 3, source, nullptr);
            glCompileShader(shader);
            int ok = 0;
            glGetShaderiv(shader, GL_COMPILE_STATUS, &ok);
            if (!ok) {
                char log[512]{};
                glGetShaderInfoLog(shader, 511, nullptr, log);
                LFLOG("Shader %s", log);
                throw std::runtime_error("shader");
            }
            return shader;
        };
        id = glCreateProgram();
        for (auto s : {compile(GL_VERTEX_SHADER, vs), compile(GL_FRAGMENT_SHADER, fs)}) {
            glAttachShader(id, s);
            glDeleteShader(s);
        }
        glLinkProgram(id);
        int ok = 0;
        glGetProgramiv(id, GL_LINK_STATUS, &ok);
        if (!ok)
            throw std::runtime_error("program");
    }
    GLint slot(const char* key) const { return glGetUniformLocation(id, key); }
    void use(const Matrix& m) const {
        glUseProgram(id);
        glUniformMatrix4fv(slot("view"), 1, GL_FALSE, m.m.data());
    }
    void vector(const char* key, V v) const { glUniform3f(slot(key), v.x, v.y, v.z); }
};
class Renderer {
    Bridge& bridge;
    Program surface, panel, line;
    GLuint textures[14]{}, buffers[4]{}, arrays[3]{};
    Json lastHUD;
    bool visible = false;
    struct Update {
        optional<World> scene;
        Json state;
    };
    std::future<Update> pending;
    void refresh() {
        if (pending.valid()) {
            if (pending.wait_for(std::chrono::seconds(0)) != std::future_status::ready)
                return;
            auto next = pending.get();
            if (next.scene) {
                bool mr = world.hasMR;
                world = std::move(*next.scene);
                if (!mr && world.hasMR)
                    world.disableCamera();
                glBindVertexArray(arrays[0]);
                upload(buffers[0], world.terrain.vertices);
                upload(buffers[1], world.terrain.indices, GL_ELEMENT_ARRAY_BUFFER);
                glBindVertexArray(0);
                LFLOG("Scene uploaded, aerial %d", world.image);
            }
            world.snapshot(std::move(next.state));
        }
        // The activity latches one immutable frame across scene/image/snapshot.
        // Parse the wire data and construct the mesh outside the OpenXR thread.
        auto scene = bridge.read(bridge.scene, world.sceneVersion);
        bool image = false;
        if (scene) {
            world = World(world.hasMR, world.hasStage);
            image = bridge.texture(textures[0]);
        }
        auto state = bridge.read(bridge.snapshot, world.version);
        if (!state)
            return;
        pending = std::async(std::launch::async, [scene = std::move(scene), state = std::move(state), image,
                                                  mr = world.hasMR, stage = world.hasStage]() {
            Update result;
            if (scene) {
                result.scene.emplace(mr, stage);
                result.scene->load(Json::parse(*scene));
                result.scene->image = image;
            }
            result.state = Json::parse(*state);
            return result;
        });
    }
    int count = 0;
    vector<Label> names;
    std::array<string, 12> cached;
    static void attr(GLuint slot, int n, int step, size_t offset, int divisor = 0) {
        glVertexAttribPointer(slot, n, GL_FLOAT, GL_FALSE, step, reinterpret_cast<void*>(offset));
        glEnableVertexAttribArray(slot);
        glVertexAttribDivisor(slot, divisor);
    }
    template <typename T>
    static void upload(GLuint id, const vector<T>& v, GLenum target = GL_ARRAY_BUFFER,
                       GLenum usage = GL_STATIC_DRAW) {
        glBindBuffer(target, id);
        glBufferData(target, sizeof(T) * v.size(), v.data(), usage);
    }
    void quad(Quad q, GLuint tex) {
        panel.vector("center", q.center);
        panel.vector("side", q.right);
        panel.vector("top", q.top);
        glBindTexture(GL_TEXTURE_2D, tex);
        glDrawArrays(GL_TRIANGLE_STRIP, 0, 4);
    }

  public:
    World world;
    Renderer(Bridge& b, bool mr, bool stage, bool srgb) : bridge(b), world(mr, stage) {
        surface.init(surfaceVS, paintFS, srgb);
        line.init(lineVS, lineFS, srgb);
        panel.init(panelVS, paintFS, srgb);
        glGenBuffers(4, buffers);
        glGenVertexArrays(3, arrays);
        glGenTextures(14, textures);
        glBindVertexArray(arrays[0]);
        glBindBuffer(GL_ARRAY_BUFFER, buffers[0]);
        glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, buffers[1]);
        attr(0, 3, sizeof(TerrainVertex), 0);
        attr(1, 3, sizeof(TerrainVertex), sizeof(V));
        for (int i = 1; i <= 2; i++) {
            glBindVertexArray(arrays[i]);
            glBindBuffer(GL_ARRAY_BUFFER, buffers[i + 1]);
            attr(0, 3, sizeof(Segment), 0, 1);
            attr(1, 3, sizeof(Segment), sizeof(V), 1);
            attr(2, 4, sizeof(Segment), 2 * sizeof(V), 1);
        }
        glBindVertexArray(0);
        glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
    }
    ~Renderer() {
        for (auto p : {surface.id, line.id, panel.id})
            glDeleteProgram(p);
        glDeleteTextures(14, textures);
        glDeleteBuffers(4, buffers);
        glDeleteVertexArrays(3, arrays);
    }
    void step(const Inputs& input, float dt) {
        refresh();
        visible = bridge.canDisplay(world);
        if (!visible) {
            world.reset();
            return;
        }
        world.step(input, dt);
        for (const auto& c : world.outbox)
            bridge.send(c);
        world.outbox.clear();
        if (world.vectorsDirty) {
            Lines all;
            for (auto& l : world.layers)
                if (l.visible)
                    all.insert(all.end(), l.lines.begin(), l.lines.end());
            count = all.size();
            upload(buffers[2], all);
            world.vectorsDirty = false;
        }
        upload(buffers[3], world.dynamic, GL_ARRAY_BUFFER, GL_STREAM_DRAW);
        if (world.hud != lastHUD) {
            bridge.texture(textures[1], &world.hud);
            lastHUD = world.hud;
        }
        names = world.labels();
        for (size_t i = 0; i < names.size(); i++) {
            auto& p = names[i];
            string key = to_string(p.color) + p.text;
            if (cached[i] != key) {
                Json label = {{"avatar", p.text}, {"color", p.color}};
                bridge.texture(textures[2 + i], &label);
                cached[i] = key;
            }
        }
    }
    void draw(const Matrix& view, int w, int h) {
        glViewport(0, 0, w, h);
        if (world.passthrough())
            glClearColor(0, 0, 0, 0);
        else
            glClearColor(.006f, .032f, .038f, 1);
        glEnable(GL_DEPTH_TEST);
        glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
        if (!visible)
            return;
        Matrix pose = view * world.placement.transform();
        if (world.showTerrain()) {
            surface.use(pose);
            glUniform1i(surface.slot("useImage"), world.image && world.aerial);
            glBindTexture(GL_TEXTURE_2D, textures[0]);
            glBindVertexArray(arrays[0]);
            glDrawElements(GL_TRIANGLES, world.terrain.indices.size(), GL_UNSIGNED_SHORT, nullptr);
        }
        // Planning overlays stay visible across folds in tabletop and in optical passthrough.
        glDisable(GL_DEPTH_TEST);
        if (world.showVectors() && count) {
            line.use(pose);
            glUniform2f(line.slot("screen"), w, h);
            glBindVertexArray(arrays[1]);
            glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, count);
        }
        glBindVertexArray(0);
        glEnable(GL_BLEND);
        panel.use(view);
        glUniform1i(panel.slot("useImage"), true);
        for (size_t i = 0; i < names.size(); i++)
            quad(names[i].surface, textures[i + 2]);
        quad(world.display(), textures[1]);
        glDisable(GL_BLEND);
        if (!world.dynamic.empty()) {
            line.use(view);
            glUniform2f(line.slot("screen"), w, h);
            glBindVertexArray(arrays[2]);
            glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, world.dynamic.size());
            glBindVertexArray(0);
        }
    }
};
} // namespace land
