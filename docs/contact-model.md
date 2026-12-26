# Estimating a rock contact between field observations

A contact is the observed **top** of weathered rock or hard rock in a field log. Mark it explicitly and give the depth below the ground at that observation in centimeters. Use consistent reference surfaces and comparable definitions across the study. Three distinct, non-collinear observations of the same type are the minimum for a local estimate.

A measured log applies at its recorded location. The estimated depth between observations is a separate model. A well's total depth, water reading, descriptive material text, soil survey restriction and regional geologic map label never become contact observations automatically.

## Reading the estimate

- The model estimates depth below local ground. If the land surface changes or the slope varies sharply, interpolated depth can produce a misleading rock shape. Check records from different dates for grading, erosion or fill.
- A supported patch requires nearby observations. No estimate is extended beyond the supported triangles. A blank area is unknown.
- The model estimates the weathered and hard contacts separately. Different sampling locations can produce inconsistent predictions. Review any inferred reversal against the logs. The model cannot establish rock strength, fracture pathways, excavation requirements or a safe design depth.
- Treat the result as a guide to further sampling. A useful validation is to reserve independent observations, compare the modeled depth against them at the same locations and report the errors and unsupported sites. There is no calibrated uncertainty interval for these estimates.

## Method and limits

The model uses Delaunay triangulation in the horizontal plane and barycentric linear interpolation of observed depths within each triangle. A depth at a supported vertex reproduces its observation. Points on an edge use the two adjacent observations. This follows the general approach described by [SciPy's linear interpolator](https://docs.scipy.org/doc/scipy/reference/generated/scipy.interpolate.LinearNDInterpolator.html). The local calculation runs in the browser with no model service. [Wisconsin Geological and Natural History Survey's depth-to-bedrock mapping report](https://data.wgnhs.wisc.edu/pubshare/WOFR2021-04.pdf#page=28) illustrates how sparse points can miss abrupt bedrock relief.

- The planner accepts at most 200 intervals in a study. Locations less than 0.01 ft apart are treated as repeats. Conflicting measured depths of one contact at a location suspend that contact model. Weathered rock recorded deeper than hard rock at the same site suspends both.
- Every triangle edge must be at most 100 m. The shortest altitude must be at least 5% of the longest edge. These are conservative display choices to limit long gaps and nearly collinear support, not empirical accuracy guarantees.
- A triangle touching or crossing the property boundary is discarded. When [geologic polygons](geology.md) exist, all three sites must share a polygon. Even a small hole, enclave or other mapped boundary touching the triangle invalidates it. No geologic coverage at a location within a partial map means no estimate there. If no polygons are available for the study, the model can use field logs alone and reports the missing constraint.
- Mapped contacts have uncertain locations and may describe different materials than the logged contact. They can only reduce support. Groundwater, rainfall and the 3D vertical scale do not change observed depths.

Run `node --test tests/contact-model.test.mjs` for planar reconstruction, repeats, conflicts, common-circle ties, interior gaps, geologic and property boundaries, support limits and deterministic behavior with 200 observations.
