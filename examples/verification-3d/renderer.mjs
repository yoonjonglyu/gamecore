// Demo-only WebGL 2 adapter. The simulation never reads presentation state.
import { blocks, check } from './world.mjs';

const vertex = `#version 300 es
layout(location=0) in vec3 pos;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 center;
layout(location=3) in vec3 size;
layout(location=4) in vec3 color;
layout(location=5) in float yaw;
uniform vec2 target;
uniform vec2 scale;
out vec3 tint;
void main() {
  float c=cos(yaw), s=sin(yaw);
  mat3 rot=mat3(c,0.,-s, 0.,1.,0., s,0.,c);
  vec3 p=center+rot*(pos*size)-vec3(target.x,0.,target.y);
  vec3 view=normalize(vec3(0.55,1.14,1.));
  vec3 right=normalize(cross(vec3(0,1,0),view));
  vec3 up=cross(view,right);
  gl_Position=vec4(dot(right,p)*scale.x,dot(up,p)*scale.y,-dot(view,p)/32.,1.);
  float light=max(dot(rot*normal,normalize(vec3(-.35,.86,.5))),0.);
  tint=color*(.52+.56*light);
}`;
const fragment = `#version 300 es
precision highp float;
in vec3 tint;
out vec4 pixel;
void main() { pixel=vec4(tint,1.); }`;

export function createRenderer(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
  check(gl, 'WebGL 2 unavailable');
  const program = gl.createProgram();
  for (const [kind, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    check(gl.getShaderParameter(shader, gl.COMPILE_STATUS), gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  check(gl.getProgramParameter(program, gl.LINK_STATUS), gl.getProgramInfoLog(program));
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  gl.clearColor(0.04, 0.076, 0.12, 1);
  const target = gl.getUniformLocation(program, 'target');
  const scale = gl.getUniformLocation(program, 'scale');
  const cube = [];
  for (let axis = 0; axis < 3; axis++) for (const sign of [-1,1]) {
    for (const corner of [0,1,3,0,3,2]) {
      const v = [0,0,0], n = [0,0,0];
      n[axis] = sign;
      v[axis] = sign / 2;
      v[(axis+1)%3] = (corner & 1) - 0.5;
      v[(axis+2)%3] = (corner >> 1) - 0.5;
      cube.push(...v, ...n);
    }
  }
  const attr = (i, count, stride, offset, divisor) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, count, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(i, divisor);
  };
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(cube), gl.STATIC_DRAW);
  attr(0,3,6,0,0); attr(1,3,6,3,0);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  attr(2,3,10,0,1); attr(3,3,10,3,1); attr(4,3,10,6,1); attr(5,1,10,9,1);
  const data = new Float32Array(10500 * 10);
  let cursor = 0;
  function box(x,y,z,w,h,d,rgb,angle=0) {
    data[cursor++] = x; data[cursor++] = y; data[cursor++] = z;
    data[cursor++] = w; data[cursor++] = h; data[cursor++] = d;
    data[cursor++] = (rgb >> 16) / 255; data[cursor++] = (rgb >> 8 & 255) / 255;
    data[cursor++] = (rgb & 255) / 255; data[cursor++] = angle;
  }
  const mint=0x55ffcd, orange=0xff8547, ink=0x102137, white=0xeaf6ff;
  box(0,-.45,0,13,.75,13,0x1b3a54);
  for (let i=-4; i<=4; i++) for (let j=-4; j<=4; j++) {
    box(i*1.42,-.05,j*1.42,1.402,.1,1.402,(i+j)%2 ? 0x406278 : 0x45677d);
  }
  for (const sign of [-1,1]) {
    box(6.4*sign,.03,0,.065,.06,12.8,mint);
    box(0,.03,6.4*sign,12.8,.06,.065,mint);
    box(6.51*sign,-.25,0,.05,.07,12.7,0x47bdb5);
    box(0,-.25,6.51*sign,12.7,.07,.05,0x47bdb5);
    for (let i=-5;i<=5;i++) {
      box(i,.01,sign*6,.025,.02,.2,white);
      box(sign*6,.01,i,.2,.02,.025,white);
    }
  }
  for (const [x,z] of blocks) {
    const bx=x/100, bz=z/100;
    box(bx+.12,.012,bz-.12,1.85,.02,1.85,0x29465a);
    box(bx,.53,bz,1.6,1.06,1.6,0x263e56);
    box(bx,.85,bz,1.62,.1,1.62,orange);
    box(bx,1.1,bz,1.53,.12,1.53,0xd5683b);
    box(bx,1.18,bz,1.3,.06,1.3,orange);
    for (const a of [-1,1]) box(bx,1.22,bz,.8,.03,.12,0xffdf99,a*.7854);
  }
  const fixed = cursor;
  function draw(instances, follow = true) {
    check(instances.length <= 10000, 'Demo limit is 10000');
    cursor = fixed;
    const spacing = Math.min(.45, 8 / Math.sqrt(instances.length));
    const hero = instances.find(p => p.asset === 'courier');
    check(hero, 'Missing courier');
    const [hx,,hz] = hero.position;
    const camera = follow ? [hx*.32,hz*.32] : [0,0];
    gl.uniform2fv(target, camera);
    const extent = follow ? 7.55 : 8.15;
    gl.uniform2f(scale, canvas.height / canvas.width / extent, 1 / extent);
    gl.viewport(0,0,canvas.width,canvas.height);
    for (const p of instances) {
      check(p.revision === '1', 'Unknown asset revision');
      const [x,y,z] = p.position;
      if (p.asset === 'beacon') {
        box(x,.12,z,spacing,.24,spacing,p.id%4 ? 0x42c9d5 : 0x94f8e0);
        continue;
      }
      check(p.asset === 'courier', 'Unknown asset');
      const angle=2*Math.atan2(p.rotation[1],p.rotation[3]);
      const c=Math.cos(angle), s=Math.sin(angle);
      const wave=Math.sin(p.animation.progress*2*Math.PI);
      const stride=p.animation.clip === 'walk' ? wave*.21 : 0;
      const bob=Math.abs(stride)*.45 + .022*wave;
      const shell=p.animation.clip === 'bump' ? orange : mint;
      function part(dx,dy,dz,w,h,d,color) {
        box(x+c*dx+s*dz,y+dy,z-s*dx+c*dz,w,h,d,color,angle);
      }
      part(0,.025,0,.93,.03,.7,0x233e51);
      for (const sign of [-1,1]) {
        part(sign*.19,.17+Math.max(0,sign*stride),sign*stride,.27,.29,.36,ink);
        part(sign*.46,.62+bob,-sign*stride,.18,.46,.28,shell);
      }
      part(0,.62+bob,0,.68,.62,.5,white);
      part(0,.68+bob,.26,.39,.16,.04,ink);
      part(0,1.25+bob,0,.91,.62,.76,shell);
      part(0,1.24+bob,.39,.76,.37,.07,ink);
      for (const dx of [-.17,.17]) part(dx,1.27+bob,.44,.075,.16,.03,white);
      part(.25,1.7+bob,0,.04,.3,.04,ink);
      part(.25,1.87+bob,0,.13,.13,.13,orange);
    }
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0,cursor), gl.DYNAMIC_DRAW);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, cursor/10);
    return { camera, boxes: cursor/10, phase: hero.animation.progress };
  }
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const info = { renderer: gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
    antialias: gl.getContextAttributes().antialias, width: canvas.width, height: canvas.height };
  function sync() {
    gl.readPixels(canvas.width/2, canvas.height/2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    check(!gl.isContextLost() && gl.getError() === gl.NO_ERROR, 'WebGL error');
  }
  return { draw, sync, info };
}
