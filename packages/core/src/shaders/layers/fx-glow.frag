#ifdef GL_ES
precision highp float;
#endif

// Glow: the layer's blurred bright parts (u_input, already Gaussian-blurred) added over the layer itself (u_color).
uniform vec2 u_resolution;
uniform sampler2D u_input;      // blurred layer
uniform sampler2D u_color;      // the layer
uniform float u_intensity;      // 0..4
uniform float u_threshold;      // 0..1: only parts brighter than this glow
uniform float u_premultiplied;

vec4 premul(vec4 s) { return u_premultiplied > 0.5 ? s : vec4(s.rgb * s.a, s.a); }

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec4 base = premul(texture2D(u_color, uv));
  vec4 blur = premul(texture2D(u_input, uv));
  // Brightness of the blurred colour decides how much of it glows (soft knee).
  vec3 straight = blur.a > 1e-5 ? blur.rgb / blur.a : vec3(0.0);
  float lum = dot(straight, vec3(0.2126, 0.7152, 0.0722));
  float k = smoothstep(u_threshold, min(1.0, u_threshold + 0.25), lum);
  vec4 glow = blur * k * u_intensity;
  // Additive light: colour adds, coverage grows (screen-like on alpha).
  vec4 outp = vec4(base.rgb + glow.rgb, base.a + glow.a * (1.0 - base.a));
  outp = min(outp, vec4(1.0));
  if (u_premultiplied > 0.5) gl_FragColor = outp;
  else gl_FragColor = vec4(outp.a > 1e-5 ? outp.rgb / outp.a : vec3(0.0), outp.a);
}
