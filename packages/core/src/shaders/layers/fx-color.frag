#ifdef GL_ES
precision highp float;
#endif

// Color Correct: brightness, contrast, saturation on the layer (alpha untouched).
uniform vec2 u_resolution;
uniform sampler2D u_input;
uniform float u_brightness;     // -100..100
uniform float u_contrast;       // -100..100
uniform float u_saturation;     // -100..100
uniform float u_premultiplied;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec4 s = texture2D(u_input, uv);
  vec3 c = u_premultiplied > 0.5 ? (s.a > 1e-5 ? s.rgb / s.a : vec3(0.0)) : s.rgb;
  c += u_brightness / 100.0;
  c = (c - 0.5) * (1.0 + u_contrast / 100.0) + 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 1.0 + u_saturation / 100.0);
  c = clamp(c, 0.0, 1.0);
  gl_FragColor = u_premultiplied > 0.5 ? vec4(c * s.a, s.a) : vec4(c, s.a);
}
