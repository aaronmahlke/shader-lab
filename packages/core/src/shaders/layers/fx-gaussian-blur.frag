#ifdef GL_ES
precision highp float;
#endif

// Gaussian Blur effect: one separable pass (horizontal or vertical) over the layer's content buffer.
// Premultiplied math (no dark fringes at soft edges); the result keeps the input's convention.
// Big radii read a pre-shrunk mip level so the taps stay smooth with a bounded tap count.

uniform vec2 u_resolution;
uniform vec2 u_inputSize;
uniform sampler2D u_input;
uniform float u_radius;        // comp px
uniform vec2 u_direction;      // (1,0) or (0,1)
uniform float u_premultiplied; // 1: the input is premultiplied (nested comps), 0: straight
uniform float u_blurScale;     // buffer px per comp px
uniform vec4 u_window;         // layer-uv window the buffer holds (zoomed layers)

const int TAPS = 48;

vec4 fetchPremul(vec2 uv, float lod) {
  vec4 s = texture2D(u_input, clamp(uv, 0.0, 1.0), lod);
  // Outside the buffer: transparent (the layer ends there), not a smeared edge.
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  s *= inside;
  return u_premultiplied > 0.5 ? s : vec4(s.rgb * s.a, s.a);
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  // Radius in this buffer's px (a zoomed window magnifies the layer by 1/w).
  float radiusPx = u_radius * u_blurScale / max(1e-4, abs(u_direction.x) * u_window.z + abs(u_direction.y) * u_window.w);
  float sigma = max(radiusPx / 2.0, 1e-3);
  float extent = 3.0 * sigma;
  float spacing = max(1.0, (2.0 * extent) / float(TAPS));
  float lod = max(0.0, log2(spacing / 1.5));
  vec2 stepUv = u_direction * spacing / u_inputSize;

  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int i = 0; i < TAPS + 1; i++) {
    float k = float(i) - float(TAPS) * 0.5;
    float x = k * spacing;
    if (abs(x) > extent + spacing) continue;
    float w = exp(-0.5 * (x * x) / (sigma * sigma));
    acc += fetchPremul(uv + stepUv * k, lod) * w;
    wsum += w;
  }
  acc /= max(wsum, 1e-6);
  if (u_premultiplied > 0.5) gl_FragColor = acc;
  else gl_FragColor = vec4(acc.a > 1e-5 ? acc.rgb / acc.a : vec3(0.0), acc.a);
}
