import {
  BoxGeometry,
  BufferGeometry,
  CylinderGeometry,
  TorusGeometry,
  CapsuleGeometry,
  ConeGeometry,
  Box3, Vector3, Scene, Color, OrthographicCamera, WebGLRenderer, HemisphereLight, DirectionalLight,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
} from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { taskFileMime, taskFileName } from './artifacts.js'
import { checkModelMesh, exportModelStl, inspectModel, modelMeshes } from './modelInspection.js'
import { readModelBytes, releaseMeshes } from './modelBytes.js'

export const MODEL_LIMIT = 2 * 1024 * 1024
const vector = (value: unknown, limit: number): [number, number, number] => {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((number) => typeof number === 'number' && Math.abs(number) <= limit)
  ) {
    throw new Error('Use three finite coordinates in a supported range.')
  }
  return [value[0], value[1], value[2]]
}

const customGeometry = (vertices: unknown, triangles: unknown) => {
  if (
    !Array.isArray(vertices) ||
    vertices.length < 3 ||
    vertices.length > 6_000 ||
    !Array.isArray(triangles) ||
    triangles.length < 1 ||
    triangles.length > 10_000
  ) {
    throw new Error('A mesh needs 3–6,000 vertices and 1–10,000 triangles.')
  }
  const coordinates = vertices.flatMap((vertex) => vector(vertex, 1_000_000))
  const indices = triangles.flatMap((triangle) => {
    const indices = vector(triangle, vertices.length - 1)
    if (
      !indices.every((number) => Number.isInteger(number) && number >= 0) ||
      new Set(indices).size !== 3
    ) {
      throw new Error('Triangle indices must point to three different vertices.')
    }
    return indices
  })
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(coordinates, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

// Render the decoded export so unit conversion, STL flattening and missing parts
// are visible to the reviewing model. Dispose the context before another task starts.
const modelViews = (root: Group | Mesh) => {
  const canvas = document.createElement('canvas')
  const renderer = new WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  const frames: string[] = []
  try {
    renderer.setSize(480, 480, false)
    const scene = new Scene()
    scene.background = new Color(0xe9eef6)
    const light = new DirectionalLight(0xffffff, 2.5)
    light.position.set(4, 7, 5)
    scene.add(root, new HemisphereLight(0xffffff, 0x98aace, 2), light)
    const box = new Box3().setFromObject(root, true)
    const center = box.getCenter(new Vector3())
    const extent = Math.max(1e-6, box.getSize(new Vector3()).length() * 0.56)
    const camera = new OrthographicCamera(-extent, extent, extent, -extent, extent / 100, 8 * extent)
    for (const [x,y,z] of [[1,0.75,1.3], [0,0,1], [0,1,0]]) {
      camera.up.set(0, z ? 1 : 0, z ? 0 : -1)
      camera.position.copy(center).addScaledVector(new Vector3(x,y,z).normalize(), 3 * extent)
      camera.lookAt(center)
      renderer.render(scene, camera)
      if (renderer.getContext().isContextLost()) { return [] }
      frames.push(canvas.toDataURL('image/jpeg', 0.84).split(',')[1])
    }
    return frames
  } finally {
    renderer.dispose()
    renderer.forceContextLoss()
  }
}

const inspectExport = async (blob: Blob, format: 'stl' | 'glb', signal: AbortSignal, review: boolean) => {
  signal.throwIfAborted()
  if (blob.size > MODEL_LIMIT) { throw new Error('The model exceeds 2 MiB. Simplify the scene.') }
  // Inspect exported bytes, not the working scene. STL flattens parts into one mesh.
  const reopened = await readModelBytes(await blob.arrayBuffer(), format)
  try {
    signal.throwIfAborted()
    const inspection = inspectModel(reopened)
    let images: string[] = []
    if (review) {
      try { images = modelViews(reopened) } catch { /* Keep geometry results without a GPU. */ }
    }
    return { blob, images, measurements: inspection.parts, sizeMm: inspection.size,
      geometry: { parts: inspection.parts.length, ...checkModelMesh(reopened) } }
  } finally { releaseMeshes(reopened) }
}

export const reviseModel = async (blob: Blob, options: Record<string, unknown>, signal: AbortSignal, review: boolean) => {
  const edits = options.edits
  if (!Array.isArray(edits) || !edits.length || edits.length > 40 || blob.size > MODEL_LIMIT ||
      options.parts || options.from_script || options.format !== 'glb') {
    throw new Error('For GLB refinements supply only source_glb, edits, format glb and a new file_name.')
  }
  const name = taskFileName(options.file_name, 'glb')
  if (name === options.source_glb) { throw new Error('Use a different file name to keep the original.') }
  const root = await readModelBytes(await blob.arrayBuffer(), 'glb')
  try {
    const meshes = modelMeshes(root)
    const original = inspectModel(root)
    const changed = new Set<number>()
    for (const edit of edits) {
      signal.throwIfAborted()
      const index = edit?.part - 1
      const mesh = meshes[index]
      if (!mesh || !Number.isInteger(edit.part) || changed.has(index) ||
          !(edit.size_mm || edit.move_mm || edit.color)) {
        throw new Error('Use one edit per part. Parts start at 1. Available parts: ' + JSON.stringify(original.parts))
      }
      changed.add(index)
      if (edit.size_mm) {
        const size = vector(edit.size_mm, 1_000_000)
        const before = original.parts[index].size
        if (size.some((d,i)=>d<=0 || !Number.isFinite(before[i]) || before[i]<=0)) {
          throw new Error('Part size must be positive on every axis.')
        }
        mesh.scale.multiply(new Vector3(...size).divide(new Vector3(...before)))
      }
      if (edit.move_mm) {
        const delta = new Vector3(...vector(edit.move_mm, 1_000_000)).multiplyScalar(0.001)
        const target = mesh.getWorldPosition(new Vector3()).add(delta)
        mesh.position.copy(mesh.parent ? mesh.parent.worldToLocal(target) : target)
      }
      if (edit.color) {
        if (typeof edit.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(edit.color) ||
            !(mesh.material instanceof MeshStandardMaterial)) { throw new Error('Invalid GLB color.') }
        const material = mesh.material.clone()
        material.color.set(edit.color)
        mesh.material = material
      }
    }
    const buffer = await new GLTFExporter().parseAsync(root,{binary:true})
    if (!(buffer instanceof ArrayBuffer)) { throw new Error('No binary model.') }
    const info = await inspectExport(new Blob([buffer],{type:taskFileMime.glb}),'glb',signal,review)
    return { ...info, name, parts: meshes.length,
      vertices: meshes.reduce((sum,mesh)=>sum+mesh.geometry.getAttribute('position').count,0) }
  } finally { releaseMeshes(root) }
}

export const makeModelFile = async (input: Record<string, unknown>, signal: AbortSignal, review = false) => {
  const format = input.format === 'stl' ? 'stl' : 'glb'
  const name = taskFileName(input.file_name, format)
  const scale = input.units === 'm' ? 1 : input.units === 'cm' ? 0.01 : 0.001
  if (
    !['mm', 'cm', 'm'].includes(String(input.units)) ||
    !Array.isArray(input.parts) ||
    !input.parts.length ||
    input.parts.length > 40
  ) {
    throw new Error('Choose mm, cm or m and provide 1–40 model parts.')
  }
  const model = new Group()
  // glTF specifies metres and a Y-up coordinate system.
  model.scale.setScalar(scale)
  let totalVertices = 0
  try {
    for (const part of input.parts) {
      signal.throwIfAborted()
      if (!part || typeof part !== 'object') {
        throw new Error('Give each part a shape and dimensions.')
      }
      const center = vector(part.center ?? [0, 0, 0], 1_000_000)
      const rotation = vector(part.rotation ?? [0, 0, 0], 3600)
      const color = part.color ?? '#5674b8'
      if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) {
        throw new Error('Use a hex color such as #5674b8.')
      }
      let geometry: BufferGeometry
      if (part.shape === 'mesh') {
        geometry = customGeometry(part.vertices, part.triangles)
      } else {
        const dimensions = vector(part.dimensions, 1_000_000)
        if (dimensions.some((size) => size <= 0)) {
          throw new Error('Each dimension must be greater than zero.')
        }
        if (part.shape === 'box') {
          geometry = new BoxGeometry(1, 1, 1)
        } else if (part.shape === 'cylinder') {
          geometry = new CylinderGeometry(0.5, 0.5, 1, 32)
        } else if (part.shape === 'cone') {
          geometry = new ConeGeometry(0.5, 1, 32)
        } else if (part.shape === 'capsule') {
          geometry = new CapsuleGeometry(0.5, 1, 8, 24)
          geometry.scale(1, 0.5, 1)
        } else if (part.shape === 'torus') {
          geometry = new TorusGeometry(0.4, 0.1, 12, 36)
          geometry.scale(1, 1, 5)
        } else if (part.shape === 'sphere') {
          geometry = new SphereGeometry(0.5, 24, 16)
        } else {
          throw new Error('Choose box, cylinder, cone, capsule, torus, sphere or mesh.')
        }
        geometry.scale(...dimensions)
      }
      const mesh = new Mesh(geometry, new MeshStandardMaterial({ color, roughness: 0.75 }))
      mesh.name = typeof part.name === 'string' ? part.name.trim().slice(0, 80) : ''
      mesh.position.set(...center)
      const radians = Math.PI / 180
      mesh.rotation.set(rotation[0] * radians, rotation[1] * radians, rotation[2] * radians)
      model.add(mesh)
      totalVertices += geometry.getAttribute('position').count
      if (totalVertices > 40_000) {
        throw new Error('Simplify the scene to at most 40,000 vertices.')
      }
    }
    const buffer =
      format === 'glb' ? await new GLTFExporter().parseAsync(model, { binary: true }) : undefined
    const blob =
      format === 'stl'
        ? exportModelStl(model)
        : buffer instanceof ArrayBuffer
          ? new Blob([buffer], { type: taskFileMime.glb })
          : undefined
    if (!blob) { throw new Error('No model was generated.') }
    return { name, parts: model.children.length, vertices: totalVertices,
      ...await inspectExport(blob, format, signal, review) }
  } finally {
    for (const mesh of model.children as Mesh<BufferGeometry, MeshStandardMaterial>[]) {
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
  }
}
