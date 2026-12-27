#include "CoverModel.hpp"
#include <cassert>
#include <fstream>
#include <iostream>
using namespace land;
using Json = nlohmann::json;

static Terrain grid(const Json& scene) {
    Terrain terrain;
    std::vector<float> z;
    for (const auto& h : scene.at("elevations"))
        z.push_back(h.is_number() ? h.get<float>() : NAN);
    terrain.build(z, scene.at("cols"), scene.at("rows"), scene.at("width"), scene.at("height"));
    return terrain;
}

int main(int argc, char** argv) {
    assert(argc == 2);
    std::ifstream file(argv[1]);
    Json demo = Json::parse(file);
    CoverModel model;
    model.load(demo, grid(demo));
    assert(model.treeCount > 0 && model.treeCount == int(demo.at("cover").at("crowns").size()));
    assert(model.buildingCount > 0 && model.buildingCount == int(demo.at("cover").at("buildings").size()));
    assert(model.treesVisible && model.buildingsVisible && model.blocks.size() % 3 == 0);
    assert(!model.tree().empty() && model.tree().size() % 3 == 0);
    for (const auto& v : model.blocks)
        assert(std::isfinite(v.base.y) && v.lift >= 0);
    std::cout << "Demo: " << model.treeCount << " canopy clusters, " << model.buildingCount
              << " buildings\n";

    Json site = Json::parse(R"({
        "cols":3,"rows":2,"width":20,"height":10,"elevations":[10,30,null,20,40,50],
        "cover":{"source":"mapped","crowns":[[2,3,25,6,1,1],[11,2,20,3,0,1]],
        "buildings":[{"points":[[1,1],[5,1],[5,5],[1,5]],"height":14,"estimated":true,
        "ends":[4],"faces":[0,1,2,0,2,3]}]}})");
    auto terrain = grid(site);
    model.load(site, terrain);
    assert(model.treeCount == 1 && std::abs(model.crowns.front().base.y - 17.f) < .001f);
    assert(model.buildingCount == 1 && model.blocks.size() == 30);
    assert(model.blocks.front().lift == 14 && model.blocks.front().base.y == 25);
    assert(model.estimatedCount == 1 && model.blocks.front().color.x == CoverModel::estimatedRoof.x);
    auto another = site["cover"]["buildings"][0];
    another["estimated"] = false;
    site["cover"]["buildings"].push_back(another);
    model.load(site, terrain);
    assert(model.estimatedCount == 1 && model.buildingCount == 2);
    assert(model.blocks[30].color.x == CoverModel::mappedRoof.x);
    assert(model.note.find("Mapped and estimated") != std::string::npos);
    site.erase("cover");
    model.load(site, terrain);
    assert(model.crowns.empty() && model.blocks.empty() && !model.treesVisible && !model.buildingsVisible);
}
