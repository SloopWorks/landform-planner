#include "World.hpp"
#include <cassert>
#include <fstream>
#include <iostream>
using namespace land;

static Json fixture() {
    return Json::parse(R"({
        "demo":true,"span":2,"count":2,"checks":2,"maximum":[0.03,0.03],
        "views":5,"total":6,"dense":0,"stations":[
          {"eye":[0,0,3],"forward":[0,0,-1]}, {"eye":[-3,0,0],"forward":[1,0,0]}],
        "geometry":"AAAAPwAAgL4AAIA/AAAAvwAAgD4AAIC/0iMAEN6A"
    })");
}

static void files() {
    auto data = fixture();
    auto result = parseSite(data.dump());
    assert(result && result->model.synthetic && result->model.cameras.size() == 2);
    assert(result->model.review.find("30 mm horizontal") != std::string::npos);
    assert(result->model.review.find("Revisit gaps") != std::string::npos);
    float point[6];
    std::memcpy(point, result->bytes.data(), sizeof(point));
    assert(point[0] == .5f && point[1] == -.25f && point[2] == 1.f && point[5] == -1.f);
    assert(result->bytes.size() == 30 && result->bytes[24] == 210 && result->bytes[29] == 128);
    // Rejection stays local and leaves the current scene intact.
    auto invalid = [&](const char* key, Json item) {
        auto copy = data;
        copy[Json::json_pointer(key)] = item;
        assert(!parseSite(copy.dump()));
    };
    invalid("/count", 0);
    invalid("/count", 240001);
    invalid("/count", 1.5);
    invalid("/count", "2");
    invalid("/checks", 1);
    invalid("/maximum/1", .30001);
    invalid("/span", 0);
    invalid("/total", 7); // 5 views of 7 is below the solve threshold
    invalid("/span", 100001);
    invalid("/dense", -1);
    invalid("/demo", 1);
    invalid("/stations/0/forward/0", 1);
    invalid("/stations/0/eye/0", 10);
    invalid("/stations/0/eye/1", true);
    invalid("/stations/0/extra", 1);
    invalid("/stations", Json::array());
    invalid("/geometry", "AA");
    invalid("/geometry", "AAAAPwAAgL4AAIA/AAAAvwAAgD4AAIC/0iMAEN6=");
    invalid("/geometry", "AADAfwAAgL4AAIA/AAAAvwAAgD4AAIC/0iMAEN6A"); // NaN
    invalid("/geometry", "AABAQAAAgL4AAIA/AAAAvwAAgD4AAIC/0iMAEN6A"); // east = 3
    invalid("/survey", "unrelated data");
    auto large = data;
    large["span"] = 100000;
    large["stations"][0]["eye"][2] = 499999;
    auto upload = parseSite(large.dump());
    assert(upload);
    auto& model = upload->model;
    auto pose = model.stop({}, {0, 0, -1}, 0);
    assert(pose.world({100000, 100000, -100000}).length() < model.depthRange(pose.scale));
    assert(!parseSite(""));
    assert(!parseSite(data.dump() + std::string(1, '\0')));
    assert(!parseSite(std::string(6000001, ' ')));
    assert(!parseSite(std::string(20000, '[')));
    assert(!parseSite(data.dump() + data.dump()));
    data["count"] = 240000;
    data["geometry"] = std::string(4800000, 'A');
    for (int i = 2; i < 48; ++i) {
        auto station = data["stations"][i % 2];
        data["stations"].push_back(station);
    }
    data["total"] = 192;
    data["views"] = 180;
    data["demo"] = false;
    result = parseSite(data.dump());
    assert(result && !result->model.synthetic && result->bytes.size() == 3600000);
    auto extra = data["stations"][0];
    data["stations"].push_back(extra);
    assert(!parseSite(data.dump()));
}

static std::string centered() {
    std::string binary = "LFGAUSS1";
    auto append = [&](const auto& data) {
        binary.append(reinterpret_cast<const char*>(data), sizeof(data));
    };
    uint32_t header[]{2, 2, 1};
    append(header);
    float camera[]{0, 0, 3.2f, 1, 0, 0, 0, 1, 0, 0, 0, 1, 560, 560, 400, 300, 800, 600, 3.2f, -1};
    camera[0] = .6f;
    append(camera);
    camera[0] = 0;
    camera[19] = 3.5f;
    append(camera);
    float centers[]{0, 0, 1, 0, 0, -1};
    append(centers);
    uint16_t shape[]{0x4700, 0x4000, 0xc000, 0xc000, 0x3c00, 0, 0, 0, 0xbc00, 0xc000, 0xc000, 0};
    append(shape);
    // Turn the long axis by 90 degrees around Z.
    shape[4] = shape[7] = 0x39a8;
    append(shape);
    return binary;
}

static void gaussianTests() {
    auto raw = centered();
    auto view = parseSite(raw);
    assert(view && view->model.gaussian && view->gaussians && view->model.camera == 1);
    assert(view->model.cameras[1].seconds == 3.5f && view->model.cameras[0].seconds < 0);
    assert(view->bytes.size() == 30 && view->bytes[24] == 255 && !view->bytes[25] && !view->bytes[26]);
    auto& data = *view->gaussians;
    assert(data.texture.size() == GaussianData::row);
    auto& x = data.texture[0];
    auto& y = data.texture[1];
    assert(x.alpha > .99f && x.alpha < 1 && x.xx > 7 * x.yy && y.yy > 7 * y.xx);
    assert(x.rg == 65280 && !x.blue && std::abs(y.xy) < .0001f);
    assert(halfFloat(1) == 0x1p-24f && halfFloat(0x3c00) == 1);
    assert(!parseSite(raw + "x") && !parseSite(raw.substr(0, raw.size() - 1)));
    auto bad = [&](int offset, auto value) {
        auto copy = raw;
        std::memcpy(copy.data() + offset, &value, sizeof(value));
        assert(!parseSite(copy));
    };
    bad(8, 0u);
    bad(8, 500001u);
    bad(12, 5001u);
    bad(16, 2u);
    bad(20 + 3 * 4, -1.f); // reflected basis
    bad(20 + 12 * 4, 0.f);
    bad(20 + 19 * 4, -.5f);
    bad(100, 1.f); // initial station must be centered
    bad(180, std::numeric_limits<float>::infinity());
    bad(204, uint16_t(0x7c00));
    bad(212, uint16_t(0));
    bad(220, uint16_t(0x5400));
    bad(226, uint16_t(1));
    auto centers =
        std::make_shared<vector<V>>(vector<V>{{0, 0, 1}, {0, 0, -1}, {0, 0, 0}, {0, 0, -1}, {0, 0, 3}});
    GaussianOrder order{centers, {0, 0, -1}, 1};
    order.sort();
    assert((order.ids == vector<uint32_t>{1, 3, 2, 0, 4}));
    order.forward.z = 1;
    order.stride = 2;
    order.sort();
    assert((order.ids == vector<uint32_t>{4, 0, 2}));
    GaussianQuality q;
    q.start(500000);
    assert(q.stride == 4);
    for (int i = 0; i < 3; i++)
        q.sample(.028f, .014f, 500000);
    assert(q.stride == 8);
    for (int i = 0; i < 500; i++)
        q.sample(.014f, .014f, 500000);
    assert(q.stride == 1);
}

// Pipe the native upload to a local, fixed-camera GLSL test without a
// persistent derived file. Only enabled on an explicit test invocation.
static int renderInput(bool table) {
    std::string raw{std::istreambuf_iterator<char>(std::cin), {}};
    auto view = parseSite(raw);
    if (!view || !view->gaussians)
        return 1;
    auto& g = *view->gaussians;
    auto placement = view->model.stop({}, {0, 0, -1}, 0);
    if (table)
        placement = {{}, {0, -.9f, -1.2f}, 1.35f / view->model.span};
    V back = table ? V{0, .6f, .8f} : V{0, 0, 1};
    V right{1, 0, 0};
    GaussianOrder order{g.centers, (back * -1).spin(-placement.yaw), 1};
    order.sort();
    auto emit = [](auto data, size_t count) {
        std::cout.write(reinterpret_cast<const char*>(data), sizeof(*data) * count);
    };
    uint32_t header[]{uint32_t(order.ids.size()), uint32_t(g.texture.size() / GaussianData::row)};
    emit(header, 2);
    for (float offset : {-.032f, .032f}) {
        auto eye = Matrix::view({offset, 0, 0}, right, cross(back, right), back);
        auto projection = Matrix::projection(-.67f, .67f, -.67f, .67f);
        auto view = projection * eye * placement.transform();
        emit(view.m.data(), 16);
    }
    emit(view->model.cameras[view->model.camera].framing.m.data(), 16);
    emit(&view->model.tableSigma, 1);
    emit(order.ids.data(), order.ids.size());
    emit(g.texture.data(), g.texture.size());
    return 0;
}

static Inputs wearer() {
    Inputs i;
    i.head = {0, 1.60f, 0};
    i.forward = {0, 0, -1};
    return i;
}
static void panel(World& w) {
    auto i = wearer();
    i.menu = true;
    w.step(i, .014f);
}
static void button(World& w, int key, Source side = LeftHand) {
    Rect box = control(key);
    Quad q = w.display();
    V target = q.center + q.right * ((box.x + box.w / 2.f) / panelPixels.w - .5f) +
               q.top * (.5f - (box.y + box.h / 2.f) / panelPixels.h);
    auto i = wearer();
    V hand = i.head + V{-.21f, -.32f, -.51f};
    i.pointers[side] = {Ray{hand, (target - hand).unit()}, true};
    w.step(i, .014f);
}
static void controls() {
    World w(true, true);
    w.load(Json::parse(R"({
        "sceneVersion":1,"fieldEligible":true,"title":"Demo","width":20,"height":20,
        "cols":2,"rows":2,"elevations":[10,10,10,10],"layers":[]
    })"));
    Json demo = Json::parse(R"({
        "version":1,"sceneVersion":1,"role":"demo","projectId":"","pins":[],"people":[]
    })");
    auto project = demo;
    project["role"] = "owner";
    project["projectId"] = "example";
    w.snapshot(project);
    w.step(wearer(), .014f);
    auto model = parseSite(fixture().dump())->model;
    panel(w);
    button(w, 26);
    assert(w.hud["headline"] == "Site model" && !w.hud["cells"][4]["enabled"]);
    button(w, 24);
    assert(!w.requestSite && !w.finishSite(model));
    button(w, 25);
    assert(w.hud["tab"] == Team);
    w.snapshot(demo);
    w.receiveVoice("ready");
    button(w, 15);
    button(w, 20);
    w.receiveVoice("site");
    w.step(wearer(), .014f);
    assert(!w.requestSite && w.hud["headline"] == "Site model");
    button(w, 24);
    assert(w.requestSite && w.siteBusy);
    w.requestSite = false;
    assert(!w.finishSite({}, "Cancelled"));
    w.step(wearer(), .014f);
    assert(w.hud["note"] == "Cancelled" && w.showTerrain());
    button(w, 24);
    w.requestSite = false;
    button(w,
           30); // leaving the import page while a file loads invalidates completion
    panel(w);   // even after reopening the same page
    assert(!w.finishSite(model) && w.showTerrain());
    button(w, 24);
    w.requestSite = false;
    button(w, 27);
    button(w, 26);
    assert(!w.finishSite(model) && !w.siteBusy);
    auto pairing = demo;
    pairing["pairCode"] = "pending";
    button(w, 24);
    w.requestSite = false;
    w.snapshot(pairing);
    w.snapshot(demo);
    assert(!w.finishSite(model) && !w.siteBusy);
    button(w, 24);
    w.requestSite = false;
    button(w, 29); // Home
    panel(w);
    button(w, 26);
    assert(!w.finishSite(model) && !w.siteBusy);
    auto study = w.placement;
    button(w, 24, RightTouch);
    w.requestSite = false;
    w.interrupt(); // normal picker pause leaves the table and import page intact
    assert(w.finishSite(model));
    w.step(wearer(), .014f);
    assert(w.site && w.passthrough() && !w.showTerrain() && !w.showVectors());
    assert(w.placement.exaggeration == 1 && w.placement.scale == 1.35f / 2);
    auto source = wearer();
    source.pointers[LeftTouch] = {Ray{source.head, (w.placement.anchor - source.head).unit()}, true};
    w.step(source, .014f);
    panel(w);
    assert(w.hud["tab"] == View && w.hud["tabs"].size() == 5);
    button(w, 15); // hidden Ask tab
    assert(w.hud["tab"] == View && !w.asking());
    button(w, 11);
    button(w, 21);
    auto table = w.placement;
    assert(table.scale > 1.35f / 2);
    button(w, 10);
    button(w, 21, LeftTouch);
    assert(!w.passthrough() && w.placement.transform().m == table.transform().m);
    panel(w);
    button(w, 23);
    assert(!w.passthrough() && w.placement.scale == 1);
    assert((w.placement.world(model.cameras[0].eye) - source.head).length() < .001f);
    panel(w);
    assert(w.hud["tabs"].size() == 2);
    button(w, 23, RightHand);
    assert(w.site->camera == 1 && w.placement.scale == 1);
    assert((w.placement.offset(model.cameras[1].forward) - source.forward).length() < .001f);
    auto back = wearer();
    back.back = true;
    w.step(back, .014f);
    assert(w.placement.transform().m == table.transform().m);
    panel(w);
    button(w, 28);
    assert(w.hud["headline"] == "Synthetic example");
    button(w, 25);
    assert(!w.site && w.passthrough() && w.showTerrain() && w.showVectors());
    assert(w.placement.transform().m == study.transform().m);
    assert(w.outbox.empty());
    panel(w);
    button(w, 26);
    button(w, 24);
    w.requestSite = false;
    assert(w.finishSite(model));
    w.snapshot(pairing); // late Team response must evict an already loaded capture
    assert(!w.site && w.showTerrain());
    w.snapshot(demo);
    panel(w);
    button(w, 27);
    button(w, 21); // zoom the original study
    assert(w.placement.scale > study.scale);
    button(w, 10);
    button(w, 26);
    button(w, 24);
    w.requestSite = false;
    assert(w.finishSite(model));
    w.reset(); // old room transform is no longer valid
    w.step(wearer(), .014f);
    panel(w);
    button(w, 25);
    assert(!w.site && w.placement.transform().m == study.transform().m);
    // Switch detail without entering the survey. A clip can have many cameras.
    panel(w);
    button(w, 26);
    button(w, 24);
    w.requestSite = false;
    auto clip = parseSite(centered())->model;
    clip.cameras.resize(24, clip.cameras.front());
    clip.views = 24;
    assert(w.finishSite(clip) && !w.canShowGuide() && !w.showFlow());
    w.step(wearer(), .014f);
    panel(w);
    button(w, 28);
    assert(w.hud["title"] == "Gaussian view" && w.hud["cells"][0]["text"] == "Use points");
    // The private Details card leaves the model movable but never enables
    // the terrain behind it. Use the capture's own span for gesture limits.
    const auto before = w.placement;
    const auto card = w.display();
    auto hands = wearer();
    for (auto side : {LeftHand, RightHand}) {
        V grip{side == LeftHand ? -.1f : .1f, 1.22f, -.46f};
        hands.pointers[side] = {Ray{grip, (before.anchor - grip).unit()}, true, grip, true};
    }
    w.step(hands, .014f);
    assert(w.holdingTable());
    for (auto side : {LeftHand, RightHand}) {
        hands.pointers[side].click = false;
        hands.pointers[side].grip = V{0, 1.22f, -.76f} + V{side == LeftHand ? -.3f : .3f, 0, 0}.spin(.5f);
    }
    for (int j = 0; j < 30; ++j)
        w.step(hands, .014f);
    w.step(wearer(), .014f);
    assert(!w.holdingTable() && std::abs(w.placement.anchor.z - before.anchor.z + .3f) < .001f);
    assert(std::abs(w.placement.scale / before.scale - 3) < .001f && std::abs(w.placement.yaw - .5f) < .001f);
    assert((w.display().center - card.center).length() < .001f && !w.showVectors());
    w.step(source, .014f);
    assert(w.hud["title"] == "Gaussian view" && w.hud["cells"][0]["text"] == "Use points");
    assert(w.outbox.empty() && !w.showTerrain() && !w.showFlow());
    button(w, 20);
    assert(w.site->pointsOnly && w.hud["cells"][0]["text"] == "Use splats");
    button(w, 20);
    button(w, 23);
    assert(!w.site->pointsOnly && w.site->camera == 11 && !w.tabletop());
    panel(w);
    button(w, 28);
    button(w, 21);
    assert(w.site->camera == 1);
    panel(w);
    assert(w.hud["note"].get<string>().find("clip +") != string::npos);
    button(w, 25);
    assert(!w.site && w.showTerrain() && w.outbox.empty());
    // No late completion may replace a project after leaving the local demo.
    panel(w);
    button(w, 26);
    button(w, 24);
    w.snapshot(project);
    assert(!w.finishSite(model) && w.showTerrain() && w.outbox.empty());
}

int main(int argc, char** argv) {
    if (argc == 2 && std::string(argv[1]) == "--gaussian-render")
        return renderInput(false);
    if (argc == 2 && std::string(argv[1]) == "--gaussian-table")
        return renderInput(true);
    files();
    gaussianTests();
    controls();
    if (argc == 2) {
        std::ifstream stream(argv[1], std::ios::binary);
        assert(stream);
        std::string json{std::istreambuf_iterator<char>(stream), {}};
        auto upload = parseSite(json);
        assert(upload && upload->model.synthetic && upload->model.count >= 100);
        std::cout << "Accepted synthetic lab export with " << upload->model.count << " points and "
                  << upload->model.cameras.size() << " cameras\n";
    }
    std::cout << "Private point, Gaussian, ordering and camera checks passed\n";
}
