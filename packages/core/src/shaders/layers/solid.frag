#ifdef GL_ES
precision highp float;  // highp everywhere: GPU (fp16 mediump on Apple) and software must render identically
#endif

uniform vec3 u_color;

void main() {
  gl_FragColor = vec4(u_color, 1.0);
}
