import { BufferGeometry, Group, LoadingManager, Material, Mesh, MeshStandardMaterial, type Object3D } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'

const validateModel = (buffer: ArrayBuffer) => {
  if (buffer.byteLength < 24 || buffer.byteLength > 2 * 1024 * 1024) {
    throw new Error('Model is outside the preview size limit')
  }
  const view = new DataView(buffer)
  const size = view.getUint32(12, true)
  if (
    view.getUint32(0, true) !== 0x46546c67 ||
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== buffer.byteLength ||
    view.getUint32(16, true) !== 0x4e4f534a ||
    size > 160_000 ||
    size + 28 > buffer.byteLength
  ) {
    throw new Error('Invalid GLB header')
  }
  const model = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, size)))
  if (
    !model ||
    model.buffers?.length !== 1 ||
    model.buffers[0].uri !== undefined ||
    model.extensionsUsed?.length ||
    model.images?.length ||
    model.skins?.length ||
    model.animations?.length ||
    model.textures?.length ||
    !Array.isArray(model.nodes) ||
    model.nodes.length > 64 ||
    !Array.isArray(model.meshes) ||
    model.meshes.length > 40 ||
    !Array.isArray(model.accessors) ||
    model.accessors.length > 300 ||
    model.accessors.some(
      (entry: { count: number; sparse?: unknown }) =>
        entry.sparse ||
        !Number.isSafeInteger(entry.count) ||
        entry.count < 1 ||
        entry.count > 90_000
    )
  ) {
    throw new Error('This preview uses self-contained meshes')
  }
  const children = new Set<number>()
  for (const [index, node] of model.nodes.entries()) {
    // The exporter writes children first. This also rules out loops in imported files.
    for (const child of node.children ?? []) {
      if (!Number.isInteger(child) || child < 0 || child >= index || children.has(child)) {
        throw new Error('Invalid model hierarchy')
      }
      children.add(child)
    }
  }
  if (
    !Array.isArray(model.scenes) ||
    model.scenes.length !== 1 ||
    !Array.isArray(model.scenes[0].nodes) ||
    model.scenes[0].nodes.length > model.nodes.length ||
    model.scenes[0].nodes.some(
      (index: number) =>
        !Number.isInteger(index) || index < 0 || index >= model.nodes.length || children.has(index)
    ) ||
    new Set(model.scenes[0].nodes).size !== model.scenes[0].nodes.length
  ) {
    throw new Error('Invalid model scene')
  }
}

export const releaseMeshes = (object: Object3D) =>
  object.traverse((item) => {
    const mesh = item as Mesh<BufferGeometry, Material | Material[]>
    if (mesh.isMesh) {
      mesh.geometry.dispose()
      for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        material.dispose()
      }
    }
  })

const readStl = (buffer: ArrayBuffer) => {
  if (
    buffer.byteLength < 84 ||
    buffer.byteLength > 2 * 1024 * 1024 ||
    84 + 50 * new DataView(buffer).getUint32(80, true) !== buffer.byteLength
  ) {
    throw new Error('Invalid binary STL')
  }
  const mesh = new Mesh(
    new STLLoader().parse(buffer),
    new MeshStandardMaterial({ color: '#8299bd' })
  )
  const root = new Group()
  root.add(mesh)
  root.scale.setScalar(0.001)
  return root
}

export async function readModelBytes(buffer: ArrayBuffer, format: 'glb' | 'stl') {
  if (format === 'stl') { return readStl(buffer) }
  validateModel(buffer)
  const manager = new LoadingManager()
  manager.setURLModifier(() => { throw new Error('External model resources are unavailable') })
  return (await new GLTFLoader(manager).parseAsync(buffer, '')).scene
}
