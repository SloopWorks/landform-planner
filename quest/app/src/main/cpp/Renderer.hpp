#pragma once
#include "Bridge.hpp"
#include "Backdrop.hpp"
#include <future>

namespace land {
constexpr const char* skyVS = R"(
layout(location=0) in vec3 direction;
layout(location=1) in vec3 tint;
uniform mat4 view;
out vec3 color;
void main(){
  vec4 p=view*vec4(direction,0.0);
  gl_Position=vec4(p.xy,0.0,p.w);
  color=tint;
})";
constexpr const char* surfaceVS = R"(
layout(location=0) in vec3 position;
layout(location=1) in vec3 uvLight;
uniform mat4 view;
out vec3 samplePoint;
void main(){
  samplePoint=uvLight;
  gl_Position=view*vec4(position,1.0);
})";
// Ground follows terrain relief. Height above ground remains at survey scale.
constexpr const char* modelVS = R"(
layout(location=0) in vec3 position;
layout(location=1) in vec3 tint;
layout(location=2) in float lift;
layout(location=3) in vec4 baseHeight;
layout(location=4) in vec4 crown;
uniform mat4 view;
uniform float relief;
uniform bool canopy;
out vec3 color;
void main(){
  vec3 p=position;
  color=tint;
  if (canopy) {
    vec2 q=p.xz*vec2(1.0,crown.w)*crown.x;
    vec2 side=crown.yz;
    p=baseHeight.xyz+vec3(dot(q,vec2(side.x,-side.y)),p.y*baseHeight.w/relief,dot(q,side.yx));
    color*=mix(vec3(.68,.89,.83),vec3(1.20,1.07,.86),fract(crown.x*2.3));
  } else {
    p.y+=lift/relief;
  }
  gl_Position=view*vec4(p,1.0);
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
    Program model, sky;
    GLuint horizon{}, scenery{};
    int skyCount{};
    bool intro{}, voiceReady{}, askOpen{};
    PanelLayout savedLayout;
    // Share hit rectangles with the bitmap painter only when the texture changes.
    static Json withLayout(Json panel, const PanelLayout& saved) {
        auto rect = [](Rect b) { return Json::array({b.x, b.y, b.w, b.h}); };
        Json layout = Json::object();
        const bool strip = panel.contains("hint"), legend = panel.contains("floating");
        const auto pixels = legend ? legendPixels : strip ? stripPixels : panelPixels;
        const auto& shape = legend ? saved.legend : strip ? saved.strip : saved.panel;
        panel["width"] = pixels.w;
        panel["height"] = pixels.h;
        panel["aspect"] = shape.width / shape.height;
        if (legend) {
            for (int k : legendKeys)
                layout[to_string(k)] = rect(legendControl(k));
        } else if (strip) {
            panel["pinned"] = saved.pinned;
            for (int k : stripKeys)
                layout[to_string(k)] = rect(dockControl(k));
        } else {
            for (int k = 10; k <= ToggleLegend; ++k)
                layout[to_string(k)] = rect(control(k));
            panel["tabs"] = tabs;
            if (panel.value("legendTab", false))
                panel["tabs"][Details] = "Legend";
        }
        panel["layout"] = std::move(layout);
        return panel;
    }
    static constexpr int legendTexture = 2, firstAvatar = 3, avatarCount = 12;
    static constexpr int pointerBuffer = 7, pointerArray = 5;
    static constexpr int pathBuffer = 8, pathArray = 6;
    GLuint textures[firstAvatar + avatarCount]{}, buffers[pathBuffer + 1]{}, arrays[pathArray + 1]{};
    Json lastHUD, lastLegend;
    bool visible = false;
    struct Update {
        optional<World> scene;
        Json state;
        ProjectLayers::Choices choices;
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
                world.restoreLayout(savedLayout);
                world.receiveVoice(voiceReady ? "ready" : "unavailable");
                if (!mr && world.hasMR)
                    world.disableCamera();
                glBindVertexArray(arrays[0]);
                upload(buffers[0], world.terrain.vertices);
                upload(buffers[1], world.terrain.indices, GL_ELEMENT_ARRAY_BUFFER);
                glBindVertexArray(0);
                upload(buffers[5], world.cover.crowns);
                upload(buffers[6], world.cover.blocks);
                LFLOG("Scene uploaded, aerial %d, canopy %d, buildings %d", world.image,
                      !world.cover.crowns.empty(), !world.cover.blocks.empty());
            }
            world.snapshot(std::move(next.state), next.choices);
        }
        // The activity latches one immutable frame across scene/image/snapshot.
        // Parse the wire data and construct the mesh outside the OpenXR thread.
        auto scene = bridge.read(bridge.scene, world.sceneVersion);
        bool image = false;
        ProjectLayers::Choices choices;
        if (scene) {
            choices = world.layerChoices();
            world = World(world.hasMR, world.hasStage);
            world.restoreLayout(savedLayout);
            image = bridge.texture(textures[0]);
        }
        auto state = bridge.read(bridge.snapshot, world.version);
        if (!state)
            return;
        pending = std::async(std::launch::async, [scene = std::move(scene), state = std::move(state), image,
                                                  choices = std::move(choices),
                                                  mr = world.hasMR, stage = world.hasStage]() mutable {
            Update result;
            if (scene) {
                result.scene.emplace(mr, stage);
                result.scene->load(Json::parse(*scene));
                result.scene->image = image;
                result.choices = std::move(choices);
            }
            result.state = Json::parse(*state);
            return result;
        });
    }
    int count = 0;
    size_t pathCount = 0;
    vector<Label> names;
    std::array<string, avatarCount> cached;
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
    Renderer(Bridge& b, bool mr, bool stage, bool srgb)
        : bridge(b), savedLayout(b.readLayout()), world(mr, stage) {
        world.restoreLayout(savedLayout);
        intro = !bridge.guideSeen(guideEdition);
        sky.init(skyVS, lineFS, srgb);
        auto background = pineRidge();
        skyCount = int(background.size());
        glGenBuffers(1, &scenery);
        glGenVertexArrays(1, &horizon);
        glBindVertexArray(horizon);
        upload(scenery, background);
        attr(0, 3, sizeof(SkyVertex), 0);
        attr(1, 3, sizeof(SkyVertex), sizeof(V));
        glBindVertexArray(0);
        surface.init(surfaceVS, paintFS, srgb);
        line.init(lineVS, lineFS, srgb);
        panel.init(panelVS, paintFS, srgb);
        model.init(modelVS, lineFS, srgb);
        glGenBuffers(std::size(buffers), buffers);
        glGenVertexArrays(std::size(arrays), arrays);
        glGenTextures(std::size(textures), textures);
        glBindVertexArray(arrays[0]);
        glBindBuffer(GL_ARRAY_BUFFER, buffers[0]);
        glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, buffers[1]);
        attr(0, 3, sizeof(TerrainVertex), 0);
        attr(1, 3, sizeof(TerrainVertex), sizeof(V));
        auto segments = [&](int array, int buffer) {
            glBindVertexArray(arrays[array]);
            glBindBuffer(GL_ARRAY_BUFFER, buffers[buffer]);
            attr(0, 3, sizeof(Segment), 0, 1);
            attr(1, 3, sizeof(Segment), sizeof(V), 1);
            attr(2, 4, sizeof(Segment), 2 * sizeof(V), 1);
        };
        segments(1, 2);
        segments(2, 3);
        segments(pointerArray, pointerBuffer);
        segments(pathArray, pathBuffer);
        glBindVertexArray(0);
        // One reusable faceted crown, one small instance per supported canopy cluster.
        upload(buffers[4], CoverModel::tree());
        for (int i : {3, 4}) {
            glBindVertexArray(arrays[i]);
            glBindBuffer(GL_ARRAY_BUFFER, buffers[i == 3 ? 4 : 6]);
            attr(0, 3, sizeof(CoverVertex), offsetof(CoverVertex, base));
            attr(1, 3, sizeof(CoverVertex), offsetof(CoverVertex, color));
            attr(2, 1, sizeof(CoverVertex), offsetof(CoverVertex, lift));
            if (i == 3) {
                glBindBuffer(GL_ARRAY_BUFFER, buffers[5]);
                attr(3, 4, sizeof(Crown), offsetof(Crown, base), 1);
                attr(4, 4, sizeof(Crown), offsetof(Crown, radius), 1);
            }
        }
        glBindVertexArray(0);
        glBlendFunc(GL_ONE, GL_ONE_MINUS_SRC_ALPHA);
    }
    ~Renderer() {
        for (auto p : {surface.id, line.id, panel.id})
            glDeleteProgram(p);
        glDeleteTextures(std::size(textures), textures);
        glDeleteProgram(sky.id);
        glDeleteBuffers(1, &scenery);
        glDeleteVertexArrays(1, &horizon);
        glDeleteProgram(model.id);
        glDeleteBuffers(std::size(buffers), buffers);
        glDeleteVertexArrays(std::size(arrays), arrays);
    }
    void step(const Inputs& input, float dt) {
        refresh();
        visible = bridge.canDisplay(world);
        if (!visible) {
            if (askOpen) {
                bridge.cancelVoice();
                askOpen = false;
            }
            world.interrupt();
            return;
        }
        if (intro && world.canShowGuide()) {
            world.guideRequested = true;
            intro = false;
        }
        string event = bridge.voice();
        if (!event.empty()) {
            if (event == "unavailable")
                voiceReady = false;
            if (event == "ready" || event == "granted" || event == "denied")
                voiceReady = true;
            world.receiveVoice(event);
        }
        world.step(input, dt);
        if (world.guideDismissed) {
            bridge.guideDone(guideEdition);
            world.guideDismissed = false;
        }
        if (world.startVoice) {
            world.startVoice = false;
            bridge.listen();
        }
        if (askOpen && !world.asking())
            bridge.cancelVoice();
        askOpen = world.asking();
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
        if (auto paths = world.takeAnnotationPaths()) {
            upload(buffers[pathBuffer], *paths);
            pathCount = paths->size();
        }
        upload(buffers[3], world.dynamic, GL_ARRAY_BUFFER, GL_STREAM_DRAW);
        upload(buffers[pointerBuffer], world.pointers, GL_ARRAY_BUFFER, GL_STREAM_DRAW);
        // The preview only changes the quad. Commit preferences and fit the
        // font once on release instead of uploading a texture on every frame.
        const bool adjusted = world.layout() != savedLayout;
        if (adjusted) {
            savedLayout = world.layout();
            bridge.saveLayout(savedLayout);
        }
        if (adjusted || world.hud != lastHUD) {
            Json data = withLayout(world.hud, savedLayout);
            bridge.texture(textures[1], &data);
            lastHUD = world.hud;
        }
        if (!world.showLegend())
            lastLegend.clear();
        else if (adjusted || world.legendHud != lastLegend) {
            Json data = withLayout(world.legendHud, savedLayout);
            bridge.texture(textures[legendTexture], &data);
            lastLegend = world.legendHud;
        }
        names = world.labels();
        for (size_t i = 0; i < names.size(); i++) {
            auto& p = names[i];
            string key = to_string(p.color) + p.text;
            if (cached[i] != key) {
                Json label = {{"avatar", p.text}, {"color", p.color}};
                bridge.texture(textures[firstAvatar + i], &label);
                cached[i] = key;
            }
        }
    }
    void draw(const Matrix& view, int w, int h) {
        glViewport(0, 0, w, h);
        if (world.passthrough())
            glClearColor(0, 0, 0, 0);
        else {
            const V palette[] = {{.006f, .032f, .038f},
                                 {0, 0, 0},
                                 {.008f, .055f, .046f},
                                 {.035f, .050f, .083f},
                                 {.078f, .036f, .085f}};
            const V color = palette[world.backdrop];
            glClearColor(color.x, color.y, color.z, 1);
        }
        glEnable(GL_DEPTH_TEST);
        glClear(GL_COLOR_BUFFER_BIT | GL_DEPTH_BUFFER_BIT);
        if (!visible)
            return;
        if (!world.passthrough() && world.backdrop == 0) {
            glDisable(GL_DEPTH_TEST);
            sky.use(view);
            glBindVertexArray(horizon);
            glDrawArrays(GL_TRIANGLES, 0, skyCount);
            glBindVertexArray(0);
            glEnable(GL_DEPTH_TEST);
        }
        Matrix pose = view * world.placement.transform();
        if (world.showTerrain()) {
            surface.use(pose);
            glUniform1i(surface.slot("useImage"), world.image && world.aerial);
            glBindTexture(GL_TEXTURE_2D, textures[0]);
            glBindVertexArray(arrays[0]);
            glDrawElements(GL_TRIANGLES, world.terrain.indices.size(), GL_UNSIGNED_SHORT, nullptr);
            auto& cover = world.cover;
            if (cover.buildingsVisible || cover.treesVisible) {
                model.use(pose);
                glUniform1f(model.slot("relief"), world.placement.exaggeration);
                if (cover.buildingsVisible && cover.buildingCount) {
                    glUniform1i(model.slot("canopy"), false);
                    glBindVertexArray(arrays[4]);
                    glDrawArrays(GL_TRIANGLES, 0, cover.blocks.size());
                }
                if (cover.treesVisible && cover.treeCount) {
                    glUniform1i(model.slot("canopy"), true);
                    glBindVertexArray(arrays[3]);
                    glDrawArraysInstanced(GL_TRIANGLES, 0, CoverModel::tree().size(), cover.treeCount);
                }
            }
        }
        // Planning overlays stay visible across folds in tabletop and in optical passthrough.
        glDisable(GL_DEPTH_TEST);
        auto strokes = [&](const Matrix& matrix, int array, size_t instances) {
            if (!instances)
                return;
            line.use(matrix);
            glUniform2f(line.slot("screen"), w, h);
            glBindVertexArray(arrays[array]);
            glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, instances);
        };
        if (world.showVectors())
            strokes(pose, 1, count);
        if (world.showMarks())
            strokes(pose, pathArray, pathCount);
        strokes(view, 2, world.dynamic.size());
        glBindVertexArray(0);
        glEnable(GL_BLEND);
        panel.use(view);
        glUniform1i(panel.slot("useImage"), true);
        for (size_t i = 0; i < names.size(); i++)
            quad(names[i].surface, textures[i + firstAvatar]);
        if (world.showLegend())
            quad(world.legendDisplay(), textures[legendTexture]);
        quad(world.display(), textures[1]);
        glDisable(GL_BLEND);
        strokes(view, pointerArray, world.pointers.size());
        glBindVertexArray(0);
    }
};
} // namespace land
