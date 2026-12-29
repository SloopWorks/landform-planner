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
constexpr const char* siteVS = R"(
layout(location=0) in vec3 position;
layout(location=1) in vec3 tint;
uniform mat4 view;
uniform float pointScale;
uniform float depthRange;
uniform bool centeredCrop;
uniform bool table;
uniform mat4 framing;
out vec3 color;
void main(){
  gl_Position=view*vec4(position,1.0);
  if(centeredCrop){
    vec3 ref=(framing*vec4(position,1.)).xyw;
    if(table) ref.xy*=vec2(.89,.77);
    if(ref.z<=0. || any(greaterThan(abs(ref.xy),vec2(ref.z))) ||
       (table && any(greaterThan(abs(position),vec3(2.4)))))
      gl_Position=vec4(0.,0.,2.,.001);
  }
  // Points have their own depth buffer pass. Keep the eye projection and near
  // clip, but use linear depth out to the model bounds, even for distant stops.
  float depth=gl_Position.w;
  if(depth>=.046) gl_Position.z=(2.*depth/depthRange-1.)*depth;
  gl_PointSize=clamp(pointScale/max(.01,gl_Position.w),1.5,12.);
  color=tint;
})";
constexpr const char* siteFS = R"(
precision highp float;
in vec3 color;
out vec4 pixel;
void main(){
  vec2 uv=gl_PointCoord-.5;
  if(dot(uv,uv)>.25) discard;
  pixel=vec4(encode(color),1.);
})";
// Project each anisotropic covariance through the actual asymmetric eye
// matrix. The derivative includes the current table rotation and scale.
constexpr const char* gaussianVS = R"(
layout(location=0) in highp uint id;
uniform highp sampler2D field;
uniform mat4 view;
uniform vec2 screen;
uniform bool table;
uniform float tableSigma;
uniform mat4 framing;
out vec3 aperture;
out vec2 sigma;
flat out vec4 tint;
void main(){
  ivec2 cell=ivec2(int(id&511u)*3,int(id>>9));
  vec4 point=texelFetch(field,cell,0);
  vec4 clip=view*vec4(point.xyz,1.);
  // Guard against outliers and splats crossing the near plane. Table mode
  // frames the central subject. Camera mode keeps distant background detail.
  gl_Position=vec4(0.,0.,2.,1.);
  tint=vec4(0.);
  sigma=vec2(0.);
  aperture=vec3(0.,0.,1.);
  if(clip.w<.046 || point.a<.00392 ||
     (table && any(greaterThan(abs(point.xyz),vec3(2.4)))))return;
  vec2 ndc=clip.xy/clip.w;
  if(any(greaterThan(abs(ndc),1.+vec2(384.)/screen)))return;
  vec4 a=texelFetch(field,cell+ivec2(1,0),0);
  vec4 b=texelFetch(field,cell+ivec2(2,0),0);
  mat3 cov=mat3(a.xyz,vec3(a.y,a.w,b.x),vec3(a.z,b.xy));
  mat4 rows=transpose(view);
  vec3 dx=(rows[0].xyz-ndc.x*rows[3].xyz)*(.5*screen.x/clip.w);
  vec3 dy=(rows[1].xyz-ndc.y*rows[3].xyz)*(.5*screen.y/clip.w);
  float xx=dot(dx,cov*dx), xy=dot(dx,cov*dy), yy=dot(dy,cov*dy);
  float mean=.5*(xx+yy);
  float gap=length(vec2(.5*(xx-yy),xy));
  if(table){
    // A stretched background splat viewed from above can obscure the
    // subject. Suppress extreme footprints outside the miniature's detail.
    float relative=sqrt(a.x+a.w+b.y)/max(.000001,tableSigma);
    if(relative>=1.5) return;
    point.a*=1.-smoothstep(1.,1.5,relative);
    point.a*=1.-smoothstep(1.85,2.4,max(abs(point.x),max(abs(point.y),abs(point.z))));
  }
  vec2 axis=abs(xy)>1.e-6 ? normalize(vec2(xy,mean+gap-xx))
                            : (xx>=yy?vec2(1.,0.):vec2(0.,1.));
  // Rotate the quad onto the eigenvectors to limit transparent overdraw.
  // Cap pathological footprints and low-pass subpixel features.
  vec2 radii=sqrt(clamp(vec2(mean+gap,mean-gap),vec2(0.),vec2(4096.,1024.))+.30);
  sigma=vec2((gl_VertexID&1)==0?-3.:3.,gl_VertexID<2?-3.:3.);
  vec2 offset=mat2(axis,vec2(-axis.y,axis.x))*(sigma*radii);
  gl_Position=vec4(clip.xy+2.*clip.w*offset/screen,0.,clip.w);
  // Map this quad corner back onto the plane of its center at constant
  // eye depth. Keep the soft edge fixed in the source camera's frame.
  vec3 right=cross(dy,rows[3].xyz),up=cross(rows[3].xyz,dx);
  vec3 corner=point.xyz+(right*offset.x+up*offset.y)/dot(dx,right);
  aperture=(framing*vec4(corner,1.)).xyw;
  if(table) aperture.xy*=vec2(.89,.77);
  vec3 rgb=vec3(floor(b.z/256.),mod(b.z,256.),b.w)/255.;
  tint=vec4(encode(rgb),point.a);
})";
constexpr const char* gaussianFS = R"(
in vec2 sigma;
in vec3 aperture;
flat in vec4 tint;
out vec4 pixel;
void main(){
  float r=dot(sigma,sigma);
  if(aperture.z<=0.) discard;
  vec2 edge=abs(aperture.xy/aperture.z);
  float fade=1.-smoothstep(.84,1.,max(edge.x,edge.y));
  float alpha=min(.995,tint.a*exp(-.5*r))*fade;
  if(r>9. || alpha<.00392)discard;
  pixel=vec4(tint.rgb*alpha,alpha);
})";
constexpr const char* surfaceVS = R"(
layout(location=0) in vec3 position;
layout(location=1) in vec2 uv;
layout(location=2) in vec3 normal;
uniform mat4 view;
uniform float relief;
uniform bool useImage;
out vec3 samplePoint;
void main(){
  vec3 n=normalize(vec3(normal.x,normal.y/relief,normal.z));
  float light=.47+.64*max(0.,dot(n,normalize(vec3(-.55,.8,-.35))));
  samplePoint=vec3(uv,useImage ? mix(1.,light,.5) : light);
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
// Project round-ended ribbons in pixels, keeping the moving crests in model
// space. Clip positions and stations together when a viewer steps across a path.
constexpr const char* flowVS = R"(
layout(location=0) in vec3 startPt;
layout(location=1) in vec3 endPt;
layout(location=2) in vec3 tint;
layout(location=3) in vec3 track;
layout(location=4) in vec2 source;
uniform mat4 view;
uniform vec2 screen;
uniform bool lifeSize;
uniform bool field;
uniform bool bank;
uniform float selected;
uniform float spacing;
flat out vec4 axis;
flat out vec4 span;
flat out vec4 metrics;
flat out vec3 water;
void main(){
  vec3 p=startPt, q=endPt;
  if(field){p.y=source.x;q.y=source.y;}
  else if(lifeSize){p.y+=.13;q.y+=.13;}
  vec4 a=view*vec4(p,1.), b=view*vec4(q,1.);
  vec2 d=track.xy/spacing;
  gl_Position=vec4(2.,2.,2.,1.);
  if(max(a.w,b.w)<.046 || (lifeSize && min(a.w,b.w)>90.))return;
  if(a.w<.046){
    float t=(.046-a.w)/(b.w-a.w);
    a=mix(a,b,t);
    d.x=mix(d.x,d.y,t);
  }
  if(b.w<.046){
    float t=(.046-b.w)/(a.w-b.w);
    b=mix(b,a,t);
    d.y=mix(d.y,d.x,t);
  }
  vec2 delta=.5*screen*(b.xy/b.w-a.xy/a.w);
  float len=length(delta);
  if(len<.002)return;
  vec2 dir=delta/len;
  axis=vec4(.5*screen*(a.xy/a.w+1.),dir);
  span=vec4(d,a.w,b.w);
  float focus=float(selected==track.z);
  float unit=clamp(screen.y/1680.,.8,1.6);
  float radius=unit*((lifeSize?6.5:2.5)+focus*1.4+(bank?1.35+focus:0.));
  metrics=vec4(len,radius,focus,lifeSize?1.:0.);
  water=tint;
  bool end=(gl_VertexID&1)!=0;
  vec4 clip=end?b:a;
  vec2 offset=dir*(end?1.:-1.)+vec2(-dir.y,dir.x)*(gl_VertexID<2?-1.:1.);
  clip.xy+=2.*offset*radius*clip.w/screen;
  // Small eye-space bias for grazing slopes, proportional to depth.
  if(lifeSize && !field)clip.z-=.0012;
  gl_Position=clip;
})";
constexpr const char* flowFS = R"(
precision highp float;
flat in vec4 axis;
flat in vec4 span;
flat in vec4 metrics;
flat in vec3 water;
uniform bool bank;
uniform float phase;
out vec4 pixel;
void main(){
  vec2 delta=gl_FragCoord.xy-axis.xy;
  float u=dot(delta,axis.zw)/metrics.x;
  float s=clamp(u,0.,1.);
  float r=length(delta-axis.zw*metrics.x*s);
  // Correct for perspective. Continue the gradient over the rounded caps
  // so a long straight ribbon has no seams where its triangles meet.
  float w=mix(span.w,span.z,s);
  float t=s*span.z/w;
  float d=mix(span.x,span.y,t)+(u-s)*(span.y-span.x)*span.z*span.w/(w*w);
  float alias=1.-smoothstep(.04,.2,fwidth(d));
  float alpha=1.-smoothstep(metrics.y-.92,metrics.y,r);
  if(metrics.w>0.)alpha*=1.-smoothstep(30.,90.,mix(span.z,span.w,t));
  if(alpha<=0.)discard;
  vec3 color=mix(vec3(.01,.09,.17),vec3(1.,.75,.16),metrics.z);
  if(!bank){
    float edge=abs(dot(delta,vec2(-axis.w,axis.z)))/metrics.y;
    float front=fract(.5+d-phase+edge*.085)-.5;
    float tail=(1.-smoothstep(.02,.36,-front))*(1.-smoothstep(-.02,.025,front));
    float crest=1.-smoothstep(.025,.065,abs(front));
    vec3 body=mix(vec3(.01,.31,.64),water,1.-.72*edge);
    body=mix(body,vec3(.31,1.,1.),.63*tail*alias);
    color=mix(body,vec3(1.),crest*alias);
  }
  pixel=vec4(encode(color)*alpha,alpha);
})";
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
                glDeleteShader(shader);
                throw std::runtime_error("shader");
            }
            return shader;
        };
        id = glCreateProgram();
        for (auto kind : {GL_VERTEX_SHADER, GL_FRAGMENT_SHADER}) {
            auto s = compile(kind, kind == GL_VERTEX_SHADER ? vs : fs);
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
    Program model, sky, site, runoff, gaussian;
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
            if (!panel.contains("tabs"))
                panel["tabs"] = tabs;
            if (panel.value("legendTab", false))
                panel["tabs"][Details] = "Legend";
        }
        panel["layout"] = std::move(layout);
        return panel;
    }
    static constexpr int legendTexture = 2, firstAvatar = 3, avatarCount = 12;
    static constexpr int pointerBuffer = 9, pointerArray = 7;
    static constexpr int orderBuffer = 10, gaussianArray = 8;
    static constexpr int pathBuffer = 11, pathArray = 9;
    GLuint textures[firstAvatar + avatarCount]{}, buffers[pathBuffer + 1]{}, arrays[pathArray + 1]{};
    Json lastHUD, lastLegend;
    bool visible = false;
    struct Update {
        optional<World> scene;
        Json state;
        ProjectLayers::Choices choices;
    };
    std::future<Update> pending;
    std::future<optional<SiteUpload>> decoding;
    int64_t pickingFor{};
    bool siteUploaded{};
    GLuint gaussianTexture{};
    std::shared_ptr<const vector<V>> centers;
    std::future<GaussianOrder> sorting;
    GaussianQuality quality;
    V sortedDirection;
    int sortedCount = 0, sortedStride = 0;

    void releaseGaussians() {
        centers.reset();
        sortedCount = sortedStride = 0;
        glDeleteTextures(1, &gaussianTexture);
        gaussianTexture = 0;
        glBindBuffer(GL_ARRAY_BUFFER, buffers[orderBuffer]);
        glBufferData(GL_ARRAY_BUFFER, 0, nullptr, GL_STREAM_DRAW);
    }
    void loadGaussians(const GaussianData& data) {
        world.site->pointsRequired = true;
        if (!gaussian.id)
            return;
        glGenTextures(1, &gaussianTexture);
        glBindTexture(GL_TEXTURE_2D, gaussianTexture);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_NEAREST);
        constexpr int row = GaussianData::row;
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA32F, row * 3, data.texture.size() / row, 0, GL_RGBA,
                     GL_FLOAT, data.texture.data());
        glBindTexture(GL_TEXTURE_2D, 0);
        if (glGetError() != GL_NO_ERROR) {
            releaseGaussians();
            return;
        }
        centers = data.centers;
        quality.start(int(centers->size()));
        world.site->pointsRequired = false;
    }
    void orderGaussians(const Inputs& input, float period, float elapsed) {
        // Never wait for a sort on the frame loop. A completed task from an
        // earlier file cannot populate the active view, even after re-opening.
        try {
            if (sorting.valid()) {
                if (sorting.wait_for(std::chrono::seconds(0)) != std::future_status::ready)
                    return;
                auto order = sorting.get();
                if (centers && centers == order.centers) {
                    upload(buffers[orderBuffer], order.ids, GL_ARRAY_BUFFER, GL_STREAM_DRAW);
                    if (glGetError() != GL_NO_ERROR)
                        throw std::runtime_error("Order upload failed");
                    sortedCount = int(order.ids.size());
                    sortedStride = order.stride;
                    sortedDirection = order.forward;
                }
            }
            if (!centers || !world.site || world.site->pointsOnly)
                return;
            quality.sample(elapsed, period, int(centers->size()));
            V forward = input.forward.spin(-world.placement.yaw);
            if (sortedStride == quality.stride && dot(forward, sortedDirection) > .99985f)
                return;
            GaussianOrder next{centers, forward, quality.stride};
            sorting = std::async(std::launch::async, [](GaussianOrder order) {
                order.sort();
                return order;
            }, std::move(next));
        } catch (const std::exception&) {
            if (world.site)
                world.site->pointsRequired = true;
            releaseGaussians();
        }
    }
    void updateSite() {
        if (siteUploaded && !world.site) {
            glBindBuffer(GL_ARRAY_BUFFER, buffers[7]);
            glBufferData(GL_ARRAY_BUFFER, 0, nullptr, GL_STATIC_DRAW);
            if (gaussianTexture)
                releaseGaussians();
            siteUploaded = false;
        }
        if (world.requestSite) {
            world.requestSite = false;
            if (pickingFor) {
                world.finishSite({}, "Previous file still opening · try again");
                return;
            }
            pickingFor = world.sceneVersion;
            bridge.openSite();
        }
        if (!pickingFor)
            return;
        if (!decoding.valid()) {
            auto bytes = bridge.site();
            if (!bytes)
                return;
            if (pickingFor != world.sceneVersion || !world.siteBusy) {
                pickingFor = 0;
                return;
            }
            if (bytes->size() < 3) {
                world.finishSite({}, bytes->empty()       ? "Cancelled · choose another view"
                                     : bytes->size() == 1 ? "No file picker · use Site model on web"
                                                          : "Cannot read file · check type and size");
                pickingFor = 0;
                return;
            }
            decoding = std::async(std::launch::async, parseSite, std::move(*bytes));
            return;
        }
        if (decoding.wait_for(std::chrono::seconds(0)) != std::future_status::ready)
            return;
        auto result = decoding.get();
        auto version = pickingFor;
        pickingFor = 0;
        if (version != world.sceneVersion)
            return;
        if (!result) {
            world.finishSite({});
            return;
        }
        if (!world.finishSite(std::move(result->model)))
            return;
        glBindVertexArray(arrays[5]);
        upload(buffers[7], result->bytes);
        attr(0, 3, 0, 0);
        glVertexAttribPointer(1, 3, GL_UNSIGNED_BYTE, GL_TRUE, 0,
                              reinterpret_cast<void*>(size_t(12 * world.site->count)));
        glEnableVertexAttribArray(1);
        glBindVertexArray(0);
        if (result->gaussians)
            loadGaussians(*result->gaussians);
        siteUploaded = true;
    }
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
                upload(buffers[8], world.flow.strips);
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
        site.init(siteVS, siteFS, srgb);
        runoff.init(flowVS, flowFS, srgb);
        try {
            gaussian.init(gaussianVS, gaussianFS, srgb);
        } catch (const std::runtime_error&) {
            glDeleteProgram(gaussian.id);
            gaussian.id = 0; // Point fallback still works.
        }
        glGenBuffers(std::size(buffers), buffers);
        glGenVertexArrays(std::size(arrays), arrays);
        glGenTextures(std::size(textures), textures);
        glBindVertexArray(arrays[gaussianArray]);
        glBindBuffer(GL_ARRAY_BUFFER, buffers[orderBuffer]);
        glVertexAttribIPointer(0, 1, GL_UNSIGNED_INT, 0, nullptr);
        glEnableVertexAttribArray(0);
        glVertexAttribDivisor(0, 1);
        glBindVertexArray(arrays[0]);
        glBindBuffer(GL_ARRAY_BUFFER, buffers[0]);
        glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, buffers[1]);
        attr(0, 3, sizeof(TerrainVertex), 0);
        attr(1, 2, sizeof(TerrainVertex), offsetof(TerrainVertex, u));
        attr(2, 3, sizeof(TerrainVertex), offsetof(TerrainVertex, normal));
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
        glBindVertexArray(arrays[6]);
        glBindBuffer(GL_ARRAY_BUFFER, buffers[8]);
        attr(0, 3, sizeof(FlowStrip), offsetof(FlowStrip, start), 1);
        attr(1, 3, sizeof(FlowStrip), offsetof(FlowStrip, end), 1);
        attr(2, 3, sizeof(FlowStrip), offsetof(FlowStrip, tint), 1);
        attr(3, 3, sizeof(FlowStrip), offsetof(FlowStrip, from), 1);
        attr(4, 2, sizeof(FlowStrip), offsetof(FlowStrip, sourceA), 1);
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
        glDeleteProgram(site.id);
        glDeleteProgram(gaussian.id);
        glDeleteTextures(1, &gaussianTexture);
        glDeleteProgram(runoff.id);
        glDeleteBuffers(std::size(buffers), buffers);
        glDeleteVertexArrays(std::size(arrays), arrays);
    }
    void interrupt() {
        visible = false;
        world.interruptPanel(lastHUD, [&] { bridge.interruptPhoto(); }, [&] {
            glBindTexture(GL_TEXTURE_2D, textures[1]);
            const uint32_t empty = 0;
            glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, 1, 1, 0, GL_RGBA, GL_UNSIGNED_BYTE, &empty);
        });
        if (askOpen) {
            bridge.cancelVoice();
            askOpen = false;
        }
    }
    void step(const Inputs& input, float dt, float elapsed) {
        refresh();
        visible = bridge.canDisplay(world);
        if (!visible) {
            interrupt();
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
        updateSite();
        names = world.step(input, dt);
        orderGaussians(input, dt, elapsed);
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
            if (!bridge.send(c))
                world.commandRejected(c);
        world.outbox.clear();
        if (world.vectorsDirty) {
            Lines all;
            for (auto& l : world.layers)
                if (l.visible && l.id != "flow")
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
            if (data.contains("profileFor"))
                data["profile"] = world.flow.reaches.at(data["profileFor"].get<size_t>()).profile;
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
        if (world.site && sortedCount && !world.site->pointsOnly) {
            glDisable(GL_DEPTH_TEST);
            glEnable(GL_BLEND);
            gaussian.use(pose);
            glUniform1i(gaussian.slot("table"), world.tabletop());
            glUniform1f(gaussian.slot("tableSigma"), world.site->tableSigma);
            const auto& camera = world.site->cameras[world.site->camera];
            glUniformMatrix4fv(gaussian.slot("framing"), 1, GL_FALSE, camera.framing.m.data());
            glUniform2f(gaussian.slot("screen"), w, h);
            glBindTexture(GL_TEXTURE_2D, gaussianTexture);
            glBindVertexArray(arrays[gaussianArray]);
            glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, sortedCount);
            glDisable(GL_BLEND);
        } else if (world.site && siteUploaded) {
            site.use(pose);
            glUniform1i(site.slot("centeredCrop"), world.site->gaussian);
            glUniform1i(site.slot("table"), world.tabletop());
            const auto& camera = world.site->cameras[world.site->camera];
            glUniformMatrix4fv(site.slot("framing"), 1, GL_FALSE, camera.framing.m.data());
            float density = world.site->span * world.placement.scale / std::sqrt(float(world.site->count));
            glUniform1f(site.slot("pointScale"), h * density);
            glUniform1f(site.slot("depthRange"), world.site->depthRange(world.placement.scale));
            glBindVertexArray(arrays[5]);
            glDrawArrays(GL_POINTS, 0, world.site->count);
        }
        if (world.showTerrain()) {
            surface.use(pose);
            glUniform1f(surface.slot("relief"), world.placement.exaggeration);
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
        glBindVertexArray(0);
        glEnable(GL_BLEND);
        if (world.showFlow()) {
            // Tabletop is a planning overlay. At eye level the terrain hides
            // distant reaches. Field placement keeps the room transparent.
            const auto& flow = world.flow;
            bool lifeSize = !world.tabletop();
            if (lifeSize && !world.fieldFlow())
                glEnable(GL_DEPTH_TEST);
            glDepthMask(GL_FALSE);
            runoff.use(pose);
            glBindVertexArray(arrays[6]);
            glUniform2f(runoff.slot("screen"), w, h);
            glUniform1i(runoff.slot("lifeSize"), lifeSize);
            glUniform1i(runoff.slot("field"), world.fieldFlow());
            glUniform1f(runoff.slot("phase"), flow.phase);
            glUniform1f(runoff.slot("spacing"), lifeSize ? 12.f : world.terrain.span / 14.f);
            glUniform1f(runoff.slot("selected"), flow.pick ? float(flow.pick->reach) : -1.f);
            for (int bank : {1, 0}) {
                glUniform1i(runoff.slot("bank"), bank);
                glDrawArraysInstanced(GL_TRIANGLE_STRIP, 0, 4, flow.strips.size());
            }
            glDepthMask(GL_TRUE);
            glDisable(GL_DEPTH_TEST);
        }
        // Keep saved paths, hover feedback and sketches above runoff ribbons.
        if (world.showMarks())
            strokes(pose, pathArray, pathCount);
        strokes(view, 2, world.dynamic.size());
        glBindVertexArray(0);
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
