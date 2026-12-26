// Unit geometries (1 x 1 x 1, base on y = 0, centred on x/z) shared by instanced meshes.
import * as THREE from 'three';

export function unitBox(): THREE.BufferGeometry {
  return new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
}

/** Gable roof: ridge along local X. */
export function unitPrism(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, 0);
  shape.lineTo(0.5, 0);
  shape.lineTo(0, 1);
  shape.closePath();
  const g = new THREE.ExtrudeGeometry(shape, { depth: 1, bevelEnabled: false });
  // shape lies in XY (x = across, y = up), extruded along +Z; rotate so the ridge runs along X
  g.translate(0, 0, -0.5);
  g.rotateY(Math.PI / 2);
  g.computeVertexNormals();
  return g;
}

export function unitCylinder(segments = 12): THREE.BufferGeometry {
  return new THREE.CylinderGeometry(0.5, 0.5, 1, segments).translate(0, 0.5, 0);
}

export function unitCone(segments = 12): THREE.BufferGeometry {
  return new THREE.ConeGeometry(0.5, 1, segments).translate(0, 0.5, 0);
}

export function unitPyramid(): THREE.BufferGeometry {
  return new THREE.ConeGeometry(Math.SQRT1_2, 1, 4).rotateY(Math.PI / 4).translate(0, 0.5, 0);
}

/** Flat ring lying on the ground, inner radius 0.42, outer 0.5 of a unit square footprint. */
export function unitRing(): THREE.BufferGeometry {
  return new THREE.RingGeometry(0.62, 0.72, 32).rotateX(-Math.PI / 2);
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

export function setTRS(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number,
  sx: number, sy: number, sz: number, rotY = 0): void {
  tmpQ.setFromAxisAngle(UP, rotY);
  tmpM.compose(tmpP.set(x, y, z), tmpQ, tmpS.set(sx, sy, sz));
  mesh.setMatrixAt(i, tmpM);
}
