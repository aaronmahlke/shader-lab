#ifdef GL_ES
precision highp float;
#endif

// Drop Shadow: the layer's blurred coverage (u_input), offset, as a dark shadow under the layer (u_color).
uniform vec2 u_resolution;
uniform sampler2D u_input;      // blurred layer
uniform sampler2D u_color;      // the layer
uniform float u_distance;       // comp px
uniform float u_angle;          // degrees, 0 = right, 90 = down
uniform float u_opacity;        // 0..100
uniform float u_blurScale;      // buffer px per comp px
uniform vec4 u_window;
uniform float u_premultiplied;

vec4 premul(vec4 s) { return u_premultiplied > 0.5 ? s : vec4(s.rgb * s.a, s.a); }

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  float a = radians(u_angle);
  // Buffer px (a zoomed window magnifies), y up in uv.
  vec2 offPx = vec2(cos(a), -sin(a)) * u_distance * u_blurScale / max(vec2(1e-4), u_window.zw);
  vec2 suv = uv - offPx / u_resolution;
  float inside = step(0.0, suv.x) * step(suv.x, 1.0) * step(0.0, suv.y) * step(suv.y, 1.0);
  float sa = premul(texture2D(u_input, clamp(suv, 0.0, 1.0))).a * inside * clamp(u_opacity / 100.0, 0.0, 1.0);
  vec4 base = premul(texture2D(u_color, uv));
  // The layer over its (black) shadow.
  vec4 outp = vec4(base.rgb, base.a + sa * (1.0 - base.a));
  if (u_premultiplied > 0.5) gl_FragColor = outp;
  else gl_FragColor = vec4(outp.a > 1e-5 ? outp.rgb / outp.a : vec3(0.0), outp.a);
}
