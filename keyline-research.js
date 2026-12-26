(() => {
  const guide = document.getElementById("keyline-research");
  if (!guide) return;

  const yeomansBook = "https://cheiodasideia.libertar.org/wp-content/uploads/2022/11/Water-for-Every-Farm-Yeomans-Keyline-Plan-Ken-B.-Yeomans-P.A.dec_.-Yeomans.pdf";
  const yeomansMethod = "https://keyline.com.au/detail01.htm";
  const mugelloStudy = "https://www.mdpi.com/2073-445x/12/1/100";
  const mugelloFigure = "https://mdpi-res.com/land/land-12-00100/article_deploy/html/images/land-12-00100-g003-550.jpg";

  guide.classList.add("keyline-research");
  guide.innerHTML = `
    <section class="research-section" aria-labelledby="research-method">
      <h3 id="research-method">Read the shape of each valley</h3>
      <p>In P. A. Yeomans’s method, the <strong>keypoint</strong> is where the steep head of a primary valley gives way to its gentler floor along the drainage centerline. The <strong>keyline</strong> follows the level contour through that point as far as the valley shoulders, where the contour starts curving around the neighboring ridges. Neighboring valleys can have keylines at different elevations.</p>
      <p><strong>Cultivation passes</strong> use a guide to lay out parallel paths. Their elevation and fall can change as they cross the slope. A ridge can have its own contour guide, with passes laid out uphill from it. Water channels, ponds, roads and planting areas form separate layers in a whole-farm plan.</p>
      <a href="${yeomansMethod}" target="_blank" rel="noopener noreferrer">Read Yeomans’s cultivation method</a>
      <a href="${yeomansBook}#page=67" target="_blank" rel="noopener noreferrer">Compare the 3D and plan drawings in Figures 5–6</a>
    </section>
    <section class="research-section" aria-labelledby="research-grid">
      <h3 id="research-grid">Use the grid to compare terrain</h3>
      <p><strong>Transects</strong> are straight sampling lines. Rotate the grid to compare sections from different bearings and tighten the spacing around smaller landforms. Compare possible breaks in slope with neighboring profiles, the contours and the 3D surface before treating them as valley keypoints.</p>
      <p><strong>Contour interval</strong> controls vertical separation between elevation lines. <strong>Pass spacing</strong> controls horizontal separation between trial rows. Field-check candidate points, rows and their direction of fall against a ground survey before laying out work.</p>
    </section>
    <section class="research-section" aria-labelledby="research-sites">
      <h3 id="research-sites">Read four annotated landscapes</h3>
      <ul class="research-cases">
        <li>
          <h4>Yobarnie · North Richmond, Australia</h4>
          <p>Pair the contour plan with the irrigation plan. Compare the ridge road, branching valleys and Redbank Creek with the separate map of feeder channels, irrigation channels and dams.</p>
          <a href="${yeomansBook}#page=64" target="_blank" rel="noopener noreferrer">Open Yobarnie’s contour and irrigation plans</a>
          <a href="https://keyline.com.au/key1maps.htm" target="_blank" rel="noopener noreferrer">View the aerial with 1 m contours and relief</a>
        </li>
        <li>
          <h4>The Plains · Murgon, Australia</h4>
          <p>Trace the as-built connections between dam and channels in Figure 1. Figure 6 illustrates how a separate ridge guide shapes the cultivation passes.</p>
          <a href="https://keyline.com.au/chnl2dam.htm" target="_blank" rel="noopener noreferrer">Open The Plains case study and figures</a>
        </li>
        <li>
          <h4>Ridgedale Farm · Sweden</h4>
          <p>Read the labeled field areas alongside the keyline plantings. The front field pairs fruit trees and berries, while the nut field uses a different cultivation pattern under pasture.</p>
          <a href="https://www.permaculturevoices.com/wp-content/uploads/2017/05/VOC225-Highlights.pdf#page=5" target="_blank" rel="noopener noreferrer">Open Ridgedale’s annotated farm plan on page 5</a>
        </li>
        <li>
          <h4>Galliano and Schifanoia · Mugello, Italy</h4>
          <p>Figure 3 shows cultivated parcels with separate guide families. The study derived its contours from a 2 m LiDAR terrain model and added a guide in some plots where the landform changed.</p>
          <a href="${mugelloFigure}" target="_blank" rel="noopener noreferrer">Open Figure 3’s arable-land layout</a>
          <a href="${mugelloStudy}" target="_blank" rel="noopener noreferrer">Read Giambastiani et al.’s LiDAR study</a>
        </li>
      </ul>
    </section>
  `;
})();
