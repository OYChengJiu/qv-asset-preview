import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import assimp from 'assimpjs';
import { fbxNormals, objNormals } from '../public/engine/import-normals_v08.mjs';

const api = await assimp();
const encode = (text) => new TextEncoder().encode(text);

function importMesh(name, source) {
  const result = api.ConvertFile(
    name,
    'assjson',
    source,
    () => false,
    () => new Uint8Array()
  );
  assert.ok(result.IsSuccess(), result.GetErrorCode());
  return JSON.parse(new TextDecoder().decode(result.GetFile(0).GetContent())).meshes[0];
}
function atOrigin(mesh) {
  let result = [];
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    if (mesh.vertices.slice(i, i + 3).every((x) => x === 0)) result.push(mesh.normals.slice(i, i + 3));
  }
  return result;
}
function close(actual, expected) {
  assert.ok(
    actual.some((v) => v.every((x, i) => Math.abs(x - expected[i]) < 1e-5)),
    JSON.stringify(actual)
  );
}
const half = Math.SQRT1_2;
const vertices = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\n';
const faces = 'f 1 2 3\nf 2 1 4\n';
const source = (group) => encode(vertices + 's ' + group + '\n' + faces);
let mesh = importMesh('test.obj', objNormals(source(1)));
close(atOrigin(mesh), [0, half, half]);
mesh = importMesh('test.obj', objNormals(source('off')));
close(atOrigin(mesh), [0, 0, 1]);
close(atOrigin(mesh), [0, 1, 0]);
mesh = importMesh('test.obj', objNormals(encode(vertices + 's 1\nf 1 2 3\ns 2\nf 2 1 4\n')));
close(atOrigin(mesh), [0, 0, 1]);
close(atOrigin(mesh), [0, 1, 0]);
const authored = encode(vertices + 'vn 1 0 0\ns on\nf 1//1 2//1 3//1\n');
assert.equal(objNormals(authored), authored);
mesh = importMesh('test.obj', objNormals(encode(vertices + 'vn 1 0 0\ns on\nf 1//-1 2 3\nf 2 1 4\n')));
close(atOrigin(mesh), [1, 0, 0]);
close(atOrigin(mesh), [0, half, half]);

// Two triangle faces share an edge at right angles, in a minimal FBX scene.
function fbxFixture(layer, tag) {
  return encode(`; FBX 7.4.0 project file
FBXHeaderExtension: {
 FBXHeaderVersion: 1003
 FBXVersion: 7400
}
Objects: {
 Geometry: 100, "Geometry::fold", "Mesh" {
  Vertices: *12 { a: 0,0,0,1,0,0,0,1,0,0,0,1 }
  PolygonVertexIndex: *6 { a: 0,1,-3,1,0,-4 }
  Edges: *5 { a: 0,1,2,4,5 }
  ${layer}
  Layer: 0 {
   Version: 100
   LayerElement: { Type: "${tag}"
    TypedIndex: 0 }
  }
 }
 Model: 101, "Model::fold", "Mesh" { Version: 232 }
}
Connections: {
 C: "OO",100,101
 C: "OO",101,0
}
`);
}
function fbxLayer(tag, mapping, reference, data) {
  return `${tag}: 0 {
   Version: 101
   Name: ""
   MappingInformationType: "${mapping}"
   ReferenceInformationType: "${reference}"
   ${data}
  }`;
}
const byGroup = (groups) =>
  fbxFixture(
    fbxLayer('LayerElementSmoothing', 'ByPolygon', 'Direct', 'Smoothing: *2 { a: ' + groups + ' }'),
    'LayerElementSmoothing'
  );
for (const [bytes, soft] of [
  [byGroup('1,1'), true],
  [byGroup('1,2'), false],
  [byGroup('1,0'), false],
  [
    fbxFixture(
      fbxLayer('LayerElementSmoothing', 'ByEdge', 'Direct', 'Smoothing: *5 { a: 1,0,0,0,0 }'),
      'LayerElementSmoothing'
    ),
    true
  ]
]) {
  mesh = importMesh('fold.fbx', await fbxNormals(bytes));
  if (soft) close(atOrigin(mesh), [0, half, half]);
  else {
    close(atOrigin(mesh), [0, 0, 1]);
    close(atOrigin(mesh), [0, 1, 0]);
  }
}
const perCorner = fbxFixture(
  fbxLayer(
    'LayerElementNormal',
    'ByPolygonVertex',
    'Direct',
    'Normals: *18 { a: 0,0,1,0,0,1,0,0,1,0,1,0,0,1,0,0,1,0 }'
  ),
  'LayerElementNormal'
);
assert.equal(await fbxNormals(perCorner), perCorner);
// A stored level alone is not an active subdivision request. Reporting it must
// leave the source mesh and its authored corner normals byte-for-byte intact.
for (const [mode, preview, render, expected] of [
  [2, 2, 3, 1],
  [3, 0, 2, 1],
  [0, 2, 3, 0],
  [1, 2, 3, 0],
  [2, 0, 0, 0],
  [4, 1, 1, 0]
]) {
  const data = encode(
    new TextDecoder()
      .decode(perCorner)
      .replace(
        '  Vertices:',
        `  Smoothness: ${mode}\n  PreviewDivisionLevels: ${preview}\n  RenderDivisionLevels: ${render}\n  Vertices:`
      )
  );
  const warnings = new Set();
  assert.equal(await fbxNormals(data, warnings), data);
  assert.equal(warnings.size, expected);
}
const indexed = fbxFixture(
  fbxLayer(
    'LayerElementNormal',
    'ByVertice',
    'IndexToDirect',
    'Normals: *6 { a: 0,0,1,1,0,0 }\nNormalsIndex: *4 { a: 1,0,1,0 }'
  ),
  'LayerElementNormal'
);
close(atOrigin(importMesh('fold.fbx', await fbxNormals(indexed))), [1, 0, 0]);

// The same folded, indexed-control-point fixture encoded as 32-/64-bit binary
// FBX with zlib-compressed arrays. Keep proprietary sample assets out of the repo.
const binaries = [
  'H4sIAAAAAAAC/91TPW/UQBBdn53bIzkQnBDfCgYpUSoaKpoUdxCw8OUQjhAFCJbbuWBk755sFzY0NEjQ0KVDoqDjT0CFUgKiSA1NpDRUNBTHrG/9ETghakYay56ZtzPv7fg6yziLmL3WvW13fcGizLbJKbJ7hpBnpLIO5q8B4xBdSRMQsS/FHQwb6HPoh8v0LYhU0tkzCUlrFfNYUeTU4ftsy6ze6eDBIxgm8QWMqfASeusqyBCSKHO5rvIO4WMkA06MIudZGOpD/JAa07ZnFRJ7Jv4QYt7Ww3TQ01fD++/p6s63reXuIknvmi9djVlWFTdkkG1KoaCQOoJD6jc1+qRGo1lf300mE/rJ/k63m6S3TX88blR8Oy7LUKwAQhDJuoxCFjhq8BdGVUMLQQA/XtcS1joLwVPlH3VU0T3WZ+OxLzYdMVLnJYjcyMbgHcBcN9NEaaOieeImjCACMYTfIQcxmxPbkJf9COW+pGGLaqzpuDEvSB8pJGuu7rz53CLk4ofGvVAjTqO3NWKqlUWqmRHGn5K1FWy4Qsx9l37OrAjP5WrlAr1tzBBIXfvRGrxdV3dPI44r5XJ6ivyf+tNaw3lVx/N5HfLv9lwv5Xl1TF9yCFwoNnKh3Mg8Ua7jE3MGod2/tmlZ1ftCTwqBN4So+Itur7bQ6HnImwwG5T9RjvJzZlmRdcl/Z78AhJhwI8UEAAA=',
  'H4sIAAAAAAAC//NOrExJLEpUcHOKUHDKzEssqlRQYJBi8JFlYNjKgB0IAdV6pCampBa5VpSk5hVn5ueVQKUYoTQrlBaAKw1LLQIp9HzNzMAwB4dqLqBqmDqQA3CCpyzYxdn9k7JSk0uK/aDyzFBxVSjN4Z6an5taUlTpkwIVCeYDEmn5OSkMjDC5YJBm39TijGhGVGfKw0wBurEkMzm1OIUHKisExBVzkhMOsNvdeDxVzUmOoSKWuW8Nmn41WPgF5OdUpufngYxJrfDMS0mtyGSDqpOEmgQELI/2////n/2iwgf2E2wMzifYv1kxYw83IZ/ESmBk5KTmpuaV+OUX5SbmeILVMWFXzw4L5FQgRxmHIha/xNzUYBArAU0FH5QW800sKMjMS/fMSwPZWQI0MaSyIDWYEyjnVAkNpMVomoWgtERQalpqUWpeciq6dl6gLDhQQvJdMouA0fkQzQg5mDcgXi1OgQWeICwa2OxuLL7EwcBgfIwpXhEt0KShNA9UNyT8WaAq+CBGpDQwuGkAHaIBT0KYwJQFe8CxgmMDHAFNzAQiAJQMZXAkZh7kWL2NZpI4LJbAQQYKVMw0wIzDgVwgPSlgf3syUBecQct4SjCrffNTUnN8UmG5jhue68AS8Cy3mYVAgL0gy1kdrNjFuZ3z8/KAKQxocrENK6rTJWGFlHMwKP35+8PLDLg38glqgan0YRgxAADIy1q2UQYAAA=='
];
for (const fixture of binaries) {
  const bytes = new Uint8Array(gunzipSync(Buffer.from(fixture, 'base64')));
  close(atOrigin(importMesh('binary-fold.fbx', await fbxNormals(bytes))), [1, 0, 0]);
}
console.log(
  'FBX indexed original normals, face/edge smoothing, hard splits and authored OBJ normals passed.'
);

// v09: source normals and smoothing flags can coexist. A per-corner normal is
// already the evaluated answer, while a single normal at a shared control
// point may be unable to describe an explicitly split edge.
const cpLayer = fbxLayer(
  'LayerElementNormal',
  'ByVertice',
  'Direct',
  'Normals: *12 { a: 1,0,0, 1,0,0, 1,0,0, 1,0,0 }'
);
const smoothing = (mapping, data, reference = 'Direct') =>
  fbxLayer('LayerElementSmoothing', mapping, reference, data);
function atVertex(mesh, position) {
  const matches = [];
  for (let i = 0; i < mesh.vertices.length; i += 3) {
    if (position.every((n, k) => mesh.vertices[i + k] === n))
      matches.push(mesh.normals.slice(i, i + 3));
  }
  return matches;
}
function hasHardOrigin(mesh) {
  close(atOrigin(mesh), [0, 0, 1]);
  close(atOrigin(mesh), [0, 1, 0]);
}
const disjoint = smoothing('ByPolygon', 'Smoothing: *2 { a: 1,2 }');
const sharedCorner = smoothing('ByPolygon', 'Smoothing: *2 { a: 1,1 }');
const edgeHard = smoothing('ByEdge', 'Smoothing: *5 { a: 0,1,1,1,1 }');
const indexedEdge = smoothing(
  'ByEdge',
  'Smoothing: *2 { a: 1,0 }\nSmoothingIndex: *5 { a: 1,0,0,0,0 }',
  'IndexToDirect'
);
for (const flags of [disjoint, edgeHard, indexedEdge]) {
  const merged = fbxFixture(cpLayer + '\n' + flags, 'LayerElementNormal');
  const mesh = importMesh('merged.fbx', await fbxNormals(merged));
  hasHardOrigin(mesh);
  close(atVertex(mesh, [0, 1, 0]), [1, 0, 0]);
  close(atVertex(mesh, [0, 0, 1]), [1, 0, 0]);
}
for (const flags of [sharedCorner, '']) {
  const src = fbxFixture(cpLayer + '\n' + flags, 'LayerElementNormal');
  assert.equal(await fbxNormals(src), src);
  close(atOrigin(importMesh('preserved.fbx', src)), [1, 0, 0]);
}
const authoredCorner = fbxLayer(
  'LayerElementNormal',
  'ByPolygonVertex',
  'IndexToDirect',
  'Normals: *6 { a: 1,0,0, 0,1,0 }\nNormalsIndex: *6 { a: 0,0,0,1,1,1 }'
);
const cornerAndHard = fbxFixture(authoredCorner + '\n' + disjoint, 'LayerElementNormal');
assert.equal(await fbxNormals(cornerAndHard), cornerAndHard);
close(atOrigin(importMesh('custom.fbx', cornerAndHard)), [1, 0, 0]);
const oneMissing = fbxFixture(
  authoredCorner.replace('0,0,0,1,1,1', '0,-1,0,1,1,1') + '\n' + disjoint,
  'LayerElementNormal'
);
const repaired = importMesh('partial.fbx', await fbxNormals(oneMissing));
close(atVertex(repaired, [1, 0, 0]), [0, 0, 1]);
close(atOrigin(repaired), [1, 0, 0]);

// Common origin of three faces with normals +Z, +X, -Y. A middle mask
// containing both groups must not cause the first and last groups to merge.
for (const [a, ab, b] of [
  [1, 3, 2],
  [-2147483648, -2147483646, 2]
]) {
  const src = fbxFixture(
    smoothing('ByPolygon', 'Smoothing: *3 { a: ' + [a, ab, b].join(',') + ' }'),
    'LayerElementSmoothing'
  );
  const fixture = new TextDecoder()
    .decode(src)
    .replace(
      'Vertices: *12 { a: 0,0,0,1,0,0,0,1,0,0,0,1 }',
      'Vertices: *15 { a: 0,0,0,1,0,0,0,1,0,0,0,1,-1,0,0 }'
    )
    .replace(
      'PolygonVertexIndex: *6 { a: 0,1,-3,1,0,-4 }',
      'PolygonVertexIndex: *9 { a: 0,1,-3,0,2,-4,0,3,-5 }'
    )
    .replace('Edges: *5 { a: 0,1,2,4,5 }', '');
  const at = atOrigin(importMesh('overlap.fbx', await fbxNormals(encode(fixture))));
  assert.equal(at.length, 3);
  close(at, [half, 0, half]);
  close(at, [1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)]);
  close(at, [half, -half, 0]);
}

// Existing weighted normals on coincident duplicated (UV seam / hard seam)
// control points are still authored and must not be welded by position.
const splitPoints = new TextDecoder()
  .decode(fbxFixture(cpLayer + '\n' + disjoint, 'LayerElementNormal'))
  .replace(
    'Vertices: *12 { a: 0,0,0,1,0,0,0,1,0,0,0,1 }',
    'Vertices: *18 { a: 0,0,0,1,0,0,0,1,0,1,0,0,0,0,0,0,0,1 }'
  )
  .replace('PolygonVertexIndex: *6 { a: 0,1,-3,1,0,-4 }', 'PolygonVertexIndex: *6 { a: 0,1,-3,3,4,-6 }')
  .replace(
    'Normals: *12 { a: 1,0,0, 1,0,0, 1,0,0, 1,0,0 }',
    'Normals: *18 { a: 1,0,0,1,0,0,1,0,0,0,0,-1,0,0,-1,0,0,-1 }'
  );
const splitBytes = encode(splitPoints);
assert.equal(await fbxNormals(splitBytes), splitBytes);
const splitMesh = importMesh('pre-split.fbx', splitBytes);
close(atOrigin(splitMesh), [1, 0, 0]);
close(atOrigin(splitMesh), [0, 0, -1]);
console.log(
  'FBX coexisting normals/edges, indexed smoothing, sparse normals, non-transitive 32-bit groups and authored split control points passed.'
);
const activeBase = new TextDecoder()
  .decode(
    fbxFixture(
      sharedCorner + '\n' + disjoint.replace('LayerElementSmoothing: 0', 'LayerElementSmoothing: 3'),
      'LayerElementSmoothing'
    )
  )
  .replace('TypedIndex: 0', 'TypedIndex: 3');
hasHardOrigin(importMesh('active-layer.fbx', await fbxNormals(encode(activeBase))));
const bothBase = new TextDecoder()
  .decode(
    fbxFixture(
      sharedCorner + '\n' + edgeHard.replace('LayerElementSmoothing: 0', 'LayerElementSmoothing: 2'),
      'LayerElementSmoothing'
    )
  )
  .replace(
    'TypedIndex: 0 }',
    'TypedIndex: 0 }\nLayerElement: { Type: "LayerElementSmoothing"\nTypedIndex: 2 }'
  );
hasHardOrigin(importMesh('combined-rules.fbx', await fbxNormals(encode(bothBase))));

// Three differently oriented faces sharing a single edge have no unique twin.
const nonmanifold = new TextDecoder()
  .decode(byGroup('1,1'))
  .replace(
    'Vertices: *12 { a: 0,0,0,1,0,0,0,1,0,0,0,1 }',
    'Vertices: *15 { a: 0,0,0,1,0,0,0,1,0,0,0,1,0,-1,0 }'
  )
  .replace(
    'PolygonVertexIndex: *6 { a: 0,1,-3,1,0,-4 }',
    'PolygonVertexIndex: *9 { a: 0,1,-3,1,0,-4,0,1,-5 }'
  )
  .replace('Smoothing: *2 { a: 1,1 }', 'Smoothing: *3 { a: 1,1,1 }');
const openFan = atOrigin(importMesh('nonmanifold.fbx', await fbxNormals(encode(nonmanifold))));
assert.equal(openFan.length, 3);
close(openFan, [0, 0, 1]);
close(openFan, [0, 1, 0]);
close(openFan, [0, 0, -1]);
console.log('Bound FBX layer selection, combined edge/face boundaries and non-manifold edges passed.');

const emptyLayer = fbxFixture(
  'LayerElementNormal: 0 { Version: 101 }\n' + disjoint,
  'LayerElementNormal'
);
hasHardOrigin(importMesh('empty-declared-normal.fbx', await fbxNormals(emptyLayer)));
console.log('Incomplete normal-layer declaration recovers using stored smoothing flags.');
