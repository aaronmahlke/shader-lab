#ifdef GL_ES
precision highp float;
#endif

// Camera stage: films the accumulated stack below as a "plate" on a plane in
// 3D. Per-fragment analytic ray/plane intersection instead of a rasterized
// quad: exact UVs at grazing angles and exact view depth for free.
// Pipeline structure adapted from evlog's Render labs (MIT, (c) 2026 HugoRCD).
// Output is LINEAR light in a (half-)float target; the lens chain downstream
// stays linear until the final camera composite encodes back to sRGB.

uniform vec2 u_resolution;   // this target's size (full frame)
uniform vec2 u_frameSize;    // full frame size in px
uniform sampler2D u_input;   // the flat stack below the camera (sRGB)

uniform float tilt;          // degrees
uniform float yaw;
uniform float roll;
uniform float zoom;          // 1 = plate height exactly fills the frame
uniform float panX;          // where the camera looks: frame fractions from the center (x right, y up)
uniform float panY;
uniform float fov;           // vertical, degrees
uniform float emission;      // >1 pushes plate highlights above 1.0 for bloom
uniform vec3 background;     // sRGB, fills everything that is not plate
uniform float u_keepAlpha;   // 1 inside nested comps: keep plate coverage, no background

vec3 srgbToLinear(vec3 c) {
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(lo, hi, step(vec3(0.04045), c));
}

mat3 plateRotation() {
  float cx = cos(radians(tilt)), sx = sin(radians(tilt));
  float cy = cos(radians(yaw)),  sy = sin(radians(yaw));
  float cz = cos(radians(roll)), sz = sin(radians(roll));
  mat3 rx = mat3(1.0, 0.0, 0.0,  0.0, cx, sx,  0.0, -sx, cx);
  mat3 ry = mat3(cy, 0.0, -sy,  0.0, 1.0, 0.0,  sy, 0.0, cy);
  mat3 rz = mat3(cz, sz, 0.0,  -sz, cz, 0.0,  0.0, 0.0, 1.0);
  return rz * rx * ry;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 ndc = uv * 2.0 - 1.0;
  float aspect = u_frameSize.x / u_frameSize.y;
  float tanHalf = tan(radians(fov) * 0.5);

  // Camera at the origin looking down -Z; plate is 2 world units tall,
  // centered at the distance that exactly fits the frame height at zoom 1.
  float dist = (1.0 / tanHalf) / max(zoom, 1e-3);
  mat3 rot = plateRotation();
  vec3 ax = rot * vec3(1.0, 0.0, 0.0);
  vec3 ay = rot * vec3(0.0, 1.0, 0.0);
  vec3 n  = rot * vec3(0.0, 0.0, 1.0);
  // Pan: the plate slides the other way along its own axes (plate is 2·aspect wide, 2 tall).
  vec3 planeCenter = vec3(0.0, 0.0, -dist) - ax * (panX * 2.0 * aspect) - ay * (panY * 2.0);

  vec3 dir = normalize(vec3(ndc.x * tanHalf * aspect, ndc.y * tanHalf, -1.0));
  float denom = dot(n, dir);
  float t = dot(n, planeCenter) / denom;

  vec3 bg = srgbToLinear(background) * (1.0 - u_keepAlpha);
  if (t <= 0.0) {
    gl_FragColor = vec4(bg, 1.0 - u_keepAlpha);
    return;
  }

  vec3 hit = t * dir;
  vec3 rel = hit - planeCenter;
  float lu = dot(rel, ax);
  float lv = dot(rel, ay);
  float halfW = aspect;
  vec2 plateUv = vec2(lu / halfW, lv) * 0.5 + 0.5;

  // Anti-alias the plate edge over ~1 screen px, converted to plate UV units
  // at the hit depth (no derivatives needed in ESSL 1.00).
  float depth = -hit.z;
  float worldPerPx = 2.0 * tanHalf * depth / u_frameSize.y;
  vec2 aa = vec2(worldPerPx / (2.0 * halfW), worldPerPx / 2.0);
  vec2 inside = smoothstep(vec2(0.0), aa, plateUv) * smoothstep(vec2(0.0), aa, 1.0 - plateUv);
  float coverage = inside.x * inside.y;

  vec4 plateSample = texture2D(u_input, clamp(plateUv, 0.0, 1.0));
  // Nested: the plate is premultiplied over transparency — keep its alpha.
  float alpha = mix(1.0, plateSample.a * coverage, u_keepAlpha);
  if (u_keepAlpha < 0.5) {
    // Root: the plate (premultiplied, coverage alpha) over the camera background.
    vec3 straight = plateSample.a > 0.0 ? plateSample.rgb / plateSample.a : vec3(0.0);
    gl_FragColor = vec4(mix(bg, srgbToLinear(straight) * emission, coverage * plateSample.a), 1.0);
    return;
  }
  vec3 plate = srgbToLinear(plateSample.rgb) * emission;
  gl_FragColor = vec4(mix(bg, plate, coverage), alpha);
}
