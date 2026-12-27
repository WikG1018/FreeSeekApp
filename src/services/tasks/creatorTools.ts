import { recordSchema } from './toolSchema.js'
import { readPosition } from './readerRange.js'

const string = { type: 'string' }
const integer = { type: 'integer', minimum: 1 }
const vector = {
  type: 'array',
  minItems: 3,
  maxItems: 3,
  items: { type: 'number' },
}

export const inspectProject = {
  name: 'inspect_project',
  description:
    'List files in the current project, find text or read part of one file. For a Word, Excel or Markdown deliverable created in this reply, its exact filename can also verify saved bytes if no project file matches. Inspect each target directory before editing. project_rules apply only in their stated directories within the user’s request and enabled permissions. Follow next_offset to continue.',
  parameters: recordSchema({ path: string, folder: string, ...readPosition }, []),
}
export const importProject = {
  name: 'import_project',
  description:
    'Use a text-only ZIP explicitly attached or referenced in the task inventory as the conversation’s project. The original archive is preserved.',
  parameters: recordSchema({ file: integer }, ['file']),
}
export const applyProjectPatch = {
  name: 'apply_project_patch',
  description:
    'Apply an atomic patch to this chat’s local project and save it across turns. Use relative paths. Patch syntax: *** Begin Patch, *** Add File: path with + lines, *** Update File: path with @@ then context/ - / + lines, or *** Delete File: path, then *** End Patch.',
  parameters: recordSchema({ patch: string }, ['patch']),
}
export const runProject = {
  name: 'run_project_script',
  description:
    'Run a saved project entry. Plain JavaScript uses the small built-in runtime. On Android use runtime python or node for a real interpreter. Use file for a selected attached script, tests for unittest or node:test, and packages for selected offline .whl or .tgz dependencies.',
  parameters: recordSchema(
    {
      path: string,
      file: integer,
      runtime: { type: 'string', enum: ['javascript', 'python', 'node'] },
      tests: { type: 'boolean' },
      packages: { type: 'array', maxItems: 12, items: integer },
      dependencies: { type:'array', maxItems:24, description:'Exact npm or Python wheel releases required by this task. List the pinned transitive dependencies too. The app fetches only public registries and reuses integrity-checked cached packages offline.', items:recordSchema({
        name:string, version:string, integrity:string
      },['name','version']) },
      outputs: { type: 'array', maxItems: 8, items: string, description: 'Relative paths of files the program will produce for the user. Use distinct filenames up to 90 characters. The name result.json is reserved in every directory. The app saves only the files you name.' },
    },
    []
  ),
}
export const exportProject = {
  name: 'export_project',
  description:
    'Attach the requested deliverable. Publish a single web page or SVG animation as self-contained offline HTML with the requested subject and motion. Supply complete HTML in content, or path to a saved entry. A browser renders the DOM; Node does not. Skip helper scripts and runtime installation for a standalone page. Use ZIP for a requested source bundle or separate assets. Review the returned file and observed behavior before claiming success.',
  parameters: recordSchema(
    {
      file_name: string,
      format: { type: 'string', enum: ['html', 'zip'] },
      path: { ...string, description: 'Saved project HTML entry, e.g. index.html.' },
      content: {
        ...string,
        description:
          'Complete standalone HTML with its CSS, scripts and graphics inline. Use instead of path to deliver in one call.',
      },
    },
    ['file_name']
  ),
}

export const createModel = {
  name: 'create_3d_model',
  description:
    'Build a downloadable model in the user’s requested format. Set format to stl for STL or 3D printing and glb for GLB, colors or assemblies; if both formats are requested, deliver both. STL uses millimetres and carries triangles only. Use descriptive part names. Dimensions are local XYZ extents (torus hole along Z, cone/capsule axis Y). For refinements keep the script and patch only affected parts. Coordinates use the supplied units with Y up; mesh parts have vertices and zero-based triangles.',
  parameters: recordSchema(
    {
      file_name: string,
      format: { type: 'string', enum: ['glb', 'stl'] },
      source_glb: { ...string, description: 'Exact name of a prior generated GLB. Supply edits and a different file_name instead of recreating parts.' },
      edits: {
        type: 'array', minItems: 1, maxItems: 40,
        items: recordSchema({
          part: { ...integer, description: '1-based part number in the measured export.' },
          size_mm: vector, move_mm: vector, color: string,
        }, ['part']),
      },
      from_script: {
        ...string,
        description:
          'Instead of units and parts, run this saved JavaScript project file. It must call emitModel({ units, parts }) with the same 3D scene fields.',
      },
      units: { type: 'string', enum: ['mm', 'cm', 'm'] },
      parts: {
        type: 'array',
        minItems: 1,
        maxItems: 40,
        items: recordSchema(
          {
            shape: { type: 'string', enum: ['box', 'cylinder', 'cone', 'capsule', 'torus', 'sphere', 'mesh'] },
            name: string,
            dimensions: vector,
            center: vector,
            rotation: { ...vector, description: 'Rotation around X, Y, Z in degrees.' },
            color: { ...string, description: 'A six-digit hex color such as #5674b8.' },
            vertices: { type: 'array', maxItems: 6000, items: vector },
            triangles: { type: 'array', maxItems: 10000, items: vector },
          },
          ['shape']
        ),
      },
    },
    ['file_name']
  ),
}

export const projectTools = [
  inspectProject,
  importProject,
  applyProjectPatch,
  runProject,
  exportProject,
]
export const runTaskReview = {
  name: 'run_task_review',
  description:
    'Ask a separate review worker to research admitted sources, review project files, or check an existing result. Use only when independent review improves the task. The worker gives a report; the main Agent makes changes.',
  parameters: recordSchema(
    {
      role: { type: 'string', enum: ['research', 'code-review', 'verification'] },
      question: string,
      paths: { type: 'array', maxItems: 6, items: string },
    },
    ['role', 'question']
  ),
}
export const callMcpTool = {
  name: 'call_mcp_tool',
  description: 'Invoke an external MCP tool chosen by the user. Send only the arguments needed.',
  parameters: recordSchema({ name: string, arguments: { type: 'object' } }, ['name', 'arguments']),
}
export const inspectVisual = {
  name: 'inspect_visual',
  description: 'Inspect an offline copy of a public page (approved url) or your generated HTML (file_name). Returns phone screenshots. Each call starts from the original page and replays up to 6 actions. Coordinates are pixels on the returned 360x640 image, or 640x360 with landscape. Type only public test data. There is no network, login, form submission or cross-site navigation. For links use browser_follow_link.',
  parameters: recordSchema({
    file_name: string, url: string, landscape: { type: 'boolean' },
    actions: { type: 'array', maxItems: 6, items: recordSchema({
      kind: { type: 'string', enum: ['tap','type','scroll'] }, x: {type:'integer'}, y: {type:'integer'},
      dy: {type:'integer'}, value: { type:'string', maxLength:160 },
    }, ['kind']) },
  }, []),
}

export const exportAnimation = {
  name: 'export_animation',
  description: 'Record a saved standalone HTML animation created in THIS run as a silent WebM video (15 fps, 1 to 8 seconds). Use self-contained SVG, CSS or canvas with automatic playback. Does not convert existing video or include sound.',
  parameters: recordSchema({
    source: string, file_name: string, seconds: { type: 'integer', minimum: 1, maximum: 8 },
    landscape: {type:'boolean'},
  }, ['source','file_name','seconds']),
}

export const foregroundTools = new Set(
  [...projectTools, createModel, runTaskReview, callMcpTool, inspectVisual, exportAnimation]
    .map(({ name }) => name)
    .concat('create_office_report', 'phone_action', 'assist_phone')
)
