import assert from 'node:assert/strict'

export const runAssistantCases = async (run) => {
  await run('memory import and old peer packets withdraw stale shared notes without exposing private text', async page => {
    const actual = await page.evaluate(async () => {
      const l = window.__audit.assistantLibrary
      await l.setMemoryEnabled(true)
      await l.setMemorySync(true)
      const agent = await l.saveAgent({prompt:'准备清单', name:'工作', memory:'private', model:null, search:true, attachments:true})
      const old = await l.saveMemory({ text:'单独报价', pinned:false })
      const before = await l.memoryPacket()
      await l.importAssistantBackup({memories:[{ ...old, text:'仅供内部参考', agentId:agent.id }],agents:[]}, true)
      await l.receiveMemoryPacket(before)
      const privateNote = (await l.readAssistantLibrary()).memories[0]
      const packet = JSON.parse(await l.memoryPacket())
      const global = await l.saveMemory({text:'允许共享的新内容',pinned:true},privateNote)
      await l.receiveMemoryPacket(before)
      const after = JSON.parse(await l.memoryPacket())
      await l.removeMemory(global)
      await l.receiveMemoryPacket(JSON.stringify(after))
      return [packet.deleted.includes(old.id),packet.memories.length,privateNote.text,global.id !== old.id,
        after.memories.map(n => n.text), (await l.readAssistantLibrary()).memories.length]
    })
    assert.deepEqual(actual, [true,0,'仅供内部参考',true,['允许共享的新内容'],0])
  })
  await run('memory packet retires shared identity on scope change and converges after duplicate edits', async page => {
    const result = await page.evaluate(async () => {
      const l = window.__audit.assistantLibrary
      await l.setMemoryEnabled(true)
      await l.setMemorySync(true)
      const agent = await l.saveAgent({prompt:'准备清单', name:'工作', memory:'private', model:null, search:true, attachments:true})
      const old = await l.saveMemory({ text:'报价单独发。', pinned:false })
      const stale = await l.memoryPacket()
      const moved = await l.saveMemory({ text:old.text, agentId:agent.id, pinned:false }, old)
      await l.receiveMemoryPacket(stale)
      const packet = JSON.parse(await l.memoryPacket())
      const a = await l.saveMemory({ text:'我喜欢游泳。', pinned:false })
      const b = await l.saveMemory({ text:'我喜欢跑步。', pinned:true })
      const remote = { ...a, revision:'remote-v2', parents:[a.revision], text:b.text }
      const raw = JSON.stringify({ ...packet, memories:[remote] })
      await l.receiveMemoryPacket(raw)
      await l.receiveMemoryPacket(raw)
      const current = await l.readAssistantLibrary()
      const merged = current.memories.find(n => n.text === b.text)
      const changed = await l.saveMemory({ text:merged.text, pinned:false }, merged)
      return [packet.memories.length, packet.deleted.includes(old.id), old.id !== moved.id,
        current.memories.some(n => n.id === moved.id && n.agentId === agent.id),
        current.memories.length, current.conflicts.length, merged.pinned, changed.pinned]
    })
    assert.deepEqual(result, [0,true,true,true,2,0,true,false])
  })
  await run('memory archive keeps expanded receipts through a real ZIP round trip', async page=>{
    const actual=await page.evaluate(async()=>{
      const a=window.__audit
      const memoryUse={references:Array.from({length:16},(_,i)=>({id:'item'+i,revision:'r'+i})),tokens:1234}
      const s=a.fixtures.session({id:'large-memory-use',messages:[
        a.fixtures.user('ask','问题'),a.fixtures.assistant('reply','回答',{memoryUse})]})
      await a.seed([s])
      const {name,blob}=await a.backup.exportHistory()
      await a.backup.importHistory(new File([blob],name,{type:'application/zip'}),undefined,async()=>new Set([s.id]))
      const receipt=(await a.db.loadSession(s.id)).messages[1].memoryUse
      return [receipt.tokens,receipt.references.length,receipt.references.at(-1).revision]
    })
    assert.deepEqual(actual,[1234,16,'r15'])
  })

  await run('memory can retrieve an unfamiliar phrasing without sending neighbouring personal facts',async page=>{
    await page.evaluate(async()=>{
      const a=window.__audit
      await a.assistantLibrary.setAutomaticMemory(true)
      for(const text of ['服装优先选择纯棉','休假喜欢去海边','我喜欢游泳，尤其是蛙泳','我喜欢收集邮票','汽车我更喜欢手动挡']){
        await a.assistantLibrary.saveMemory({text,pinned:false})
      }
    })
    await page.waitForFunction(()=>{
      const a=window.__audit
      const notes=a.assistantLibrary.useAssistantLibrary.getState().data.memories
      return a.assistantMemory.selectMemories(notes,'我放假爱去哪儿？',undefined,800).some(n=>n.text.includes('海边'))
    })
    const matches=await page.evaluate(()=>{
      const a=window.__audit
      const notes=a.assistantLibrary.useAssistantLibrary.getState().data.memories
      return ['买衣服时我喜欢什么面料？','同事想买衣服','买轿车时我对变速箱有什么要求？'].map(q=>a.assistantMemory.selectMemories(notes,q,undefined,800).map(n=>n.text))
    })
    assert.deepEqual(matches,[['服装优先选择纯棉'],[],['汽车我更喜欢手动挡']])
  })
  await run('memory distinguishes generic sentence starts and weak associations from the actual subject',async page=>{
    await page.evaluate(async()=>window.__audit.assistantLibrary.setAutomaticMemory(true))
    await page.waitForFunction(()=>{
      const notes=[{id:'home',revision:'rev',text:'我的故乡在昆明',updatedAt:1,pinned:false}]
      return window.__audit.assistantMemory.selectMemories(notes,'我老家在哪里？',undefined,800).length===1
    })
    const matches=await page.evaluate(()=>{
      const notes=['我一般坐靠窗的位置','我去图书馆习惯坐一楼','我出差只订无烟房','旅行攻略包含素食餐厅']
        .map((text,i)=>({id:'case'+i,revision:'revision'+i,text,updatedAt:i,pinned:false}))
      return ['我一般在图书馆几层看书？','出发前我会预留多久去候机？','旅行背包怎么选'].map(
        q=>window.__audit.assistantMemory.selectMemories(notes,q,undefined,800).map(n=>n.text))
    })
    assert.deepEqual(matches,[['我去图书馆习惯坐一楼'],[],[]])
  })
  await run('memory groups related turns and retains unsent evidence on a different subject',async page=>{
    await page.evaluate(async()=>{
      const a=window.__audit
      await a.seed([a.fixtures.session({id:'multi'})])
      a.settings.setApiKey('fixture-evidence')
      a.settings.setSearch(false)
      await a.assistantLibrary.setAutomaticMemory(true)
      window.inputs=[]
      window.fetch=async(_,init)=>{
        const body=JSON.parse(init.body)
        if(String(body.system).startsWith('Extract only stable preferences')){
          window.inputs.push(JSON.parse(body.messages[0].content))
          return a.response('{"items":[]}')
        }
        return a.response('收到')
      }
      for(const text of ['核对图纸时，我喜欢先看总表。','我喜欢看科幻电影。','对照图纸时，我希望总表更清晰。','审核工程图纸时我更想先看总表。']){
        a.drafts.setDraftText('multi',text)
        a.store.sendMessage('multi')
        await a.waitIdle()
      }
    })
    await page.waitForFunction(()=>window.__audit.assistantLibrary.useAssistantLibrary.getState().data.result==='empty')
    const output=await page.evaluate(()=>[window.inputs.length,window.inputs[0].length,window.inputs[0].some(x=>x.includes('电影')),window.__audit.assistantLibrary.useAssistantLibrary.getState().data.jobs.length])
    assert.deepEqual(output,[1,3,false,1])
  })
  await run('memory learns natural wording, respects a temporary exception and forgets only its target', async page=>{
    const observed = await page.evaluate(async()=>{
      const a=window.__audit,l=a.assistantLibrary
      await a.seed(['one','two'].map(id=>a.fixtures.session({id})))
      a.settings.setApiKey('fixture-natural')
      a.settings.setSearch(false)
      await l.setAutomaticMemory(true)
      const prompts=[]
      window.fetch=async(_,init)=>{prompts.push(JSON.parse(init.body).system);return a.response('收到')}
      const ask=async(text,id='one')=>{
        a.store.useChatStore.setState({activeId:id})
        a.drafts.setDraftText(id,text)
        a.store.sendMessage(id)
        await a.waitIdle()
        return l.readAssistantLibrary()
      }
      for(const msg of ['我叫小林，周六去看车。','我做暖通设计已经八年了。','我不吃香菜。','以后周报用表格，但这次用 PDF。','记住，我喜欢喝咖啡。','记住，我现在不喜欢喝咖啡。'])await ask(msg)
      const saved=await ask('我喜欢喝咖啡吗？','two')
      const prompt=prompts.at(-1)
      await ask('我喜欢下班后去跑步。')
      const before=await ask('忘记我对咖啡的偏好。')
      const after=await ask('我喜欢喝咖啡吗？','two')
      return {texts:saved.memories.map(n=>n.text),prompt,after:JSON.stringify([after.memories,after.activity,prompts.at(-1)]), hints:before.jobs.filter(j=>j.kind==='hint').length}
    })
    assert.deepEqual(observed.texts.sort(),['我叫小林','我做暖通设计已经八年了','我不吃香菜','周报用表格','我现在不喜欢喝咖啡'].sort())
    assert.match(observed.prompt,/现在不喜欢喝咖啡/)
    assert.doesNotMatch(observed.prompt,/我喜欢喝咖啡|看车/)
    assert.doesNotMatch(observed.after,/咖啡/)
    assert.equal(observed.hints,1)
  })
  await run('memory does not stop at 600 and expands references with available context',async page=>{
    const result=await page.evaluate(async()=>{
      const {assistantLibrary:l,assistantMemory:m}=window.__audit
      const notes=Array.from({length:605},(_,i)=>({id:'item'+i,revision:'r'+i,updatedAt:i,text:i<15?'海滨小区项目清单第'+i+'项':'其他条件'+i,pinned:false}))
      await l.importAssistantBackup({memories:notes,agents:[]},false)
      await l.saveMemory({text:'本地新建的第606条',pinned:false})
      const backup=await l.readAssistantBackup(new File([await l.exportAssistantLibrary()],'demo.json'))
      return [backup.memories.length,m.selectMemories(backup.memories,'请整理海滨小区项目清单',undefined,100000).length]
    })
    assert.deepEqual(result,[606,15])
  })

  await run('memory isolates project instructions and never exports model secrets or permissions',async page=>{
    const result=await page.evaluate(async()=>{
      const a=window.__audit,l=a.assistantLibrary
      await a.seed([a.fixtures.session({id:'project',persona:{name:'实验场景',prompt:'仅用于本次测试'}}),a.fixtures.session({id:'other'})])
      a.settings.setApiKey('fixture-project-key')
      a.settings.setSearch(false)
      await l.setAutomaticMemory(true)
      await l.setMemorySync(true)
      const prompts=[]
      window.fetch=async(_,request)=>{prompts.push(JSON.parse(request.body).system);return a.response('知道了')}
      for(const [id,text] of [['project','以后周报都用表格。'],['project','写一份周报。'],['other','写一份周报。']]){
        a.drafts.setDraftText(id,text)
        a.store.sendMessage(id)
        await a.waitIdle()
      }
      const snapshot=await l.memoryPacket()
      const backup=await(await l.exportAssistantLibrary()).text()
      return {prompts:prompts.map(p=>String(p).includes('周报都用表格')),cloud:JSON.parse(snapshot).memories.length,
        permissionLeak:/fixture-project-key|memoryPermit|automaticExcludedProviders|automaticAllowedConnections|jobs|grants/.test(backup+snapshot)}
    })
    assert.deepEqual(result,{prompts:[false,true,false],cloud:0,permissionLeak:false})
  })

  await run('memory startup keeps unsent evidence and consumes a pair once after a restart',async page=>{
    await page.evaluate(async()=>{
      const a=window.__audit,l=a.assistantLibrary
      await a.seed([a.fixtures.session({id:'survive'})])
      a.settings.setApiKey('fixture-restart-key')
      a.settings.setSearch(false)
      await l.setAutomaticMemory(true)
      window.fetch=async()=>a.response('收到')
      for(const text of ['工程进度汇报我喜欢先看目录。','工程进度汇报我希望有简明目录。']){
        a.drafts.setDraftText('survive',text)
        a.store.sendMessage('survive')
        await a.waitIdle()
      }
    })
    const before=await page.evaluate(async()=> (await window.__audit.assistantLibrary.readAssistantLibrary()).jobs)
    assert.equal(before.length,2)
    assert.doesNotMatch(JSON.stringify(before),/工程进度|简明目录|fixture-restart-key/)
    await page.reload()
    await page.waitForFunction(()=>window.__audit?.store.useChatStore.getState().ready)
    await page.evaluate(()=>{
      const a=window.__audit
      window.reviewCount=0
      const before=window.fetch
      window.fetch=async (url,init)=>{
        if (!new URL(url,location.href).pathname.endsWith('/anthropic/v1/messages')) return before(url,init)
        if (!String(JSON.parse(init.body).system).startsWith('Extract only stable preferences')) throw Error('Unexpected model request')
        window.reviewCount++
        return a.response('{"items":[]}')
      }
    })
    await page.waitForFunction(()=>window.__audit.assistantLibrary.useAssistantLibrary.getState().data.result==='empty',undefined,{timeout:16000})
    assert.deepEqual(await page.evaluate(async()=>[window.reviewCount,(await window.__audit.assistantLibrary.readAssistantLibrary()).jobs.length,window.__audit.assistantLibrary.useAssistantLibrary.getState().data.maintenance.requests]),[1,0,1])
  })

  await run('memory evidence excludes secrets, respects pauses and can undo multiple changes together',async page=>{
    const result=await page.evaluate(async()=>{
      const a=window.__audit,l=a.assistantLibrary
      await a.seed([a.fixtures.session({id:'permits'})])
      a.settings.setApiKey('local-testing-only')
      a.settings.setSearch(false)
      await l.setAutomaticMemory(true)
      const payloads=[]
      window.fetch=async(_,request)=>{
        const body=JSON.parse(request.body)
        payloads.push(body.system)
        return a.response('收到')
      }
      const ask=async text=>{
        a.drafts.setDraftText('permits',text)
        a.store.sendMessage('permits')
        await a.waitIdle()
        return l.readAssistantLibrary()
      }
      await ask('记住，我的测试验证码是829412。')
      await ask('记住，我的收货地址是示例路25号。')
      a.store.setSessionMemoryPaused('permits',true)
      await ask('我喜欢阅读项目目录。')
      a.store.setSessionMemoryPaused('permits',false)
      await l.setAutomaticMemoryProvider('deepseek',false)
      await ask('记住，我叫小叶。')
      await l.setAutomaticMemoryProvider('deepseek',true)
      const current=await ask('以后叫我小林，用简体中文，周报都用表格。')
      await l.undoAutomaticMemory(current.activity.map(e=>e.id))
      const after=await ask('帮我写周报。')
      const backup=await(await l.exportAssistantLibrary()).text()
      return {saved:current.memories.length, jobs:current.jobs.length,after:after.memories.length,
        leaked:/829412|示例路|小林|小叶|项目目录/.test(JSON.stringify([after,backup,payloads.at(-1)]))}
    })
    assert.deepEqual(result,{saved:3,jobs:0,after:0,leaked:false})
  })
  await run('memory recalls a verified previous decision but ignores it after deleting the chat',async page=>{
    const result=await page.evaluate(async()=>{
      const a=window.__audit,l=a.assistantLibrary
      await a.seed([a.fixtures.session({id:'first'}),a.fixtures.session({id:'second'})])
      a.settings.setApiKey('fixture-memory-decision')
      a.settings.setSearch(false)
      await l.setAutomaticMemory(true)
      const payloads=[]
      window.fetch=async(_,request)=>{payloads.push(JSON.parse(request.body).system);return a.response('知道了')}
      for(const [id,text] of [['first','我决定采用橡木桌面'],['second','上次桌面选的哪种材料？'],['second','上次桌面选的哪种材料？']]){
        if(payloads.length===2)await l.cleanSessionMemory('first',true)
        a.drafts.setDraftText(id,text)
        a.store.sendMessage(id)
        await a.waitIdle()
      }
      return payloads.map(s=>String(s).includes('橡木桌面'))
    })
    assert.deepEqual(result,[false,true,false])
  })
  await run('memory import detects replacement conflicts in preview and again at commit', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit, l = a.assistantLibrary
      const original = await l.saveMemory({ text: '周报请按团队分类', pinned: false })
      const file = new File([await l.exportAssistantLibrary()], 'memories.json')
      const backup = await l.readAssistantBackup(file)
      await l.saveMemory({ text: '日记请按日期分类', pinned: false }, original)
      const agent = await l.saveAgent({
        name: '仅本地', prompt: '整理信息', model: null, search: false, attachments: false, memory: 'private',
      })
      await l.saveMemory({ text: original.text, pinned: false, agentId: agent.id })
      const scoped = l.memoryReplacementConflict((await l.readAssistantLibrary()).memories, backup)
      await l.saveMemory({ text: original.text, pinned: true })
      let conflict
      try {
        await l.importAssistantBackup(backup, true)
      } catch (error) {
        conflict = error.reason
      }
      await l.importAssistantBackup(backup, false)
      await l.importAssistantBackup(backup, false)
      a.settingsDialog.openSettings('memories')
      return { scoped, conflict, backup: await file.text(), notes: (await l.readAssistantLibrary()).memories }
    })
    assert.equal(result.scoped, false)
    assert.equal(result.conflict, 'duplicate')
    assert.equal(result.notes.length, 3)
    assert.ok(result.notes.some(note => note.text === '日记请按日期分类'))
    await page.getByRole('button', { name: /记忆与 Agent 备份/ }).click()
    await page.getByTestId('settings-scroll').locator('input[type=file]').setInputFiles({
      name: 'memories.json', mimeType: 'application/json', buffer: Buffer.from(result.backup),
    })
    const preview = page.getByRole('dialog', { name: '确认导入配置' })
    await preview.getByText(/替换会在同一范围内产生重复记忆/).waitFor()
    assert.ok(await preview.getByRole('button', { name: '替换同项' }).isDisabled())
    await preview.getByRole('button', { name: '保留本机同项' }).click()
    await preview.waitFor({ state: 'hidden' })
  })

  await run('memory scope resets when its last removed agent disappears', async (page) => {
    await page.evaluate(async () => {
      const a = window.__audit, l = a.assistantLibrary
      const agent = await l.saveAgent({
        name: '整理助手', prompt: '归档', model: null, search: false, attachments: false, memory: 'private',
      })
      await l.saveMemory({ text: '保留的全局记忆', pinned: false })
      await l.saveMemory({ text: '独立记忆', pinned: false, agentId: agent.id })
      window.agentBeforeRemoval = agent
      a.settingsDialog.openSettings('memories')
    })
    const scope = page.getByRole('button', { name: '适用范围', exact: true })
    const global = page.getByRole('button', { name: /保留的全局记忆/ })
    const filter = async name => {
      await scope.click()
      await page.getByRole('option', { name }).click()
      await global.waitFor({ state: 'hidden' })
    }
    await filter('整理助手')
    await page.evaluate(() => window.__audit.assistantLibrary.removeAgent(window.agentBeforeRemoval))
    await global.waitFor()
    await filter('已移除的 Agent')
    await page.evaluate(async () => {
      const l = window.__audit.assistantLibrary
      const old = (await l.readAssistantLibrary()).memories.find(n => n.agentId)
      await l.importAssistantBackup({ memories: [{ ...old, agentId: undefined }], agents: [] }, true)
    })
    await global.waitFor()
    await page.evaluate(async () => {
      const l = window.__audit.assistantLibrary
      await l.saveMemory({ text: '待删除的记忆', pinned: false, agentId: window.agentBeforeRemoval.id })
    })
    await filter('已移除的 Agent')
    await page.evaluate(async () => {
      const l = window.__audit.assistantLibrary
      await l.removeMemory((await l.readAssistantLibrary()).memories.find(n => n.agentId))
    })
    await global.waitFor()
    assert.equal(await scope.count(), 0)
  })

  await run('English automatic memory changes the format without losing the invoice subject', async (page) => {
    for (const preposition of ['for', 'in']) {
      const result = await page.evaluate(async preposition => {
        const a = window.__audit, l = a.assistantLibrary
        const chat = 'invoices-' + preposition
        a.settings.setApiKey('memory-test')
        a.settings.setSearch(false)
        await a.seed([a.fixtures.session({ id: chat, title: 'Invoices' })])
        await l.setAutomaticMemory(true)
        const report = await l.saveMemory({ text: 'use Word for reports', pinned: false })
        const original = window.fetch
        window.fetch = async (url, init) => String(url).includes('/anthropic/v1/messages')
          ? a.response('OK.') : original(url, init)
        const send = async text => {
          a.drafts.setDraftText(chat, text)
          a.store.sendMessage(chat)
          await a.waitIdle()
          return l.readAssistantLibrary()
        }
        const first = await send('Always use PDF ' + preposition + ' invoices.')
        const prior = first.memories.find(n => n.id !== report.id)
        await send('From now on, switch to CSV.')
        window.fetch = original
        const updated = await l.readAssistantLibrary()
        const saved = updated.activity[0].prior?.id === prior.id
        await l.undoAutomaticMemory(updated.activity[0].id)
        const restored = (await l.readAssistantLibrary()).memories
        for (const note of restored) await l.removeMemory(note)
        return [saved, updated.memories.find(n => n.id === prior.id).text,
          updated.memories.find(n => n.id === report.id).text, restored.find(n => n.id === prior.id).text]
      }, preposition)
      assert.deepEqual(result, [true, 'use CSV ' + preposition + ' invoices', 'use Word for reports',
        'use PDF ' + preposition + ' invoices'])
    }
  })

  await run('resuming an older Agent task uses the current memory permission', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      a.settings.setApiKey('synthetic-key')
      a.settings.setSearch(false)
      await a.assistantLibrary.setAutomaticMemory(true)
      const agent = await a.assistantLibrary.saveAgent({
        name: '工程审阅', prompt: '请检查工程报告。', model: null, search: false, attachments: true, memory: 'private',
      })
      const note = '测试偏好：报告首行写工程编号。'
      await a.assistantLibrary.saveMemory({ text: note, agentId: agent.id, pinned: true })
      const id = 'old-agent-task'
      const replyId = 'old-agent-reply'
      await a.seed([a.fixtures.session({
        id, mode: 'agent', agentRunMode: 'task', agent: { id: agent.id, revision: agent.revision },
        messages: [
          a.fixtures.user('question', '请审阅工程报告。'),
          a.fixtures.assistant(replyId, '已检查第一部分。', {
            connection: { providerId: 'deepseek' },
            systemPrompt: agent.prompt,
            agent: { id: agent.id, name: agent.name, search: false, attachments: true, memory: 'private' },
            status: 'stopped',
            task: {
              steps: [], plan: [], artifacts: [],
              run: { id: replyId, mode: 'task', status: 'paused', reason: 'user', revision: 0, criteria: [], met: [],
                budgetMinutes: 5, budgetRequests: 12, segmentRequests: 1, totalRequests: 1, startedAt: Date.now() - 700, elapsedMs: 700 },
            },
          }),
        ],
      })])
      const before = await a.assistantMemory.memoryForRequest({
        sessionId: id, agentId: agent.id, connection: { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-key' },
        query: '审核项目报告', availableTokens: 800, paused: () => false,
        nativeWeb: false, skippedConnections: new Set(), signal: new AbortController().signal,
      })
      await a.assistantLibrary.saveAgent({ ...agent, memory: 'off' }, agent)
      const requests = []
      const fetcher = window.fetch
      window.fetch = async (url, init) => {
        if (new URL(url).pathname.endsWith('/anthropic/v1/messages')) {
          requests.push(init.body)
          return a.response('合成任务结束。')
        }
        return fetcher(url, init)
      }
      const resumed = a.store.resumeAgentRun(id, replyId)
      await a.waitIdle()
      return { resumed, before: before.text.includes(note), sent: requests.length,
        included: requests.some((body) => body.includes(note)),
        status: a.store.useChatStore.getState().sessionCache[id].messages.at(-1).status }
    })
    assert.deepEqual(result, { resumed: true, before: true, sent: 1, included: false, status: 'done' })
  })

  await run('memory excludes existing notes containing the current extension credential', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const marker = 'SyntheticLocalFixture-432'
      await a.assistantLibrary.setAutomaticMemory(true)
      await a.assistantLibrary.saveMemory({ text: '测试标记 ' + marker, pinned: true })
      a.agentExtensions.saveAgentExtensions({
        mcp: { key: marker, endpoint: 'https://extension.example.test', tools: [], enabled: [] },
      })
      const saved = await a.assistantLibrary.saveMemory({ text: '另一个测试标记 ' + marker, pinned: true }).catch(() => null)
      const recalled = await a.assistantMemory.memoryForRequest({
        sessionId: 'test-chat', connection: { kind: 'deepseek', model: 'deepseek-flash', apiKey: 'synthetic-key' },
        query: '测试标记', availableTokens: 800, paused: () => false, nativeWeb: false,
        skippedConnections: new Set(), signal: new AbortController().signal,
      })
      return { detected: a.assistantLibrary.containsCredential(marker), saved: Boolean(saved), recalled: recalled.text.includes(marker) }
    })
    assert.deepEqual(result, { detected: true, saved: false, recalled: false })
  })

  await run('automatic memory captures a durable second sentence in a long turn and excludes quoted and temporary instructions', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const id = 'memory-sentence-fixture'
      await a.seed([a.fixtures.session({ id })])
      await a.assistantLibrary.setAutomaticMemory(true)
      a.settings.setApiKey('fixture-natural-memory')
      a.settings.setSearch(false)
      window.fetch = async () => a.response('收到。')
      for (const input of [
        '请复述“这是一段对话。以后校对都用 Word。”',
        "Please copy this phrase: 'First sentence. Always use JSON.'",
        '> 以后请把回复写成诗。\n今天只要两行。',
        '这次请用 Word。以后都用 PDF 可以吗？',
        '故事里的角色说：以后只写英文。',
        '给你代码。\n```\n以后都用 CSV。\n```',
        '以后把我的标记 tp-0123456789abcdef0123456789abcdef 加到报告末尾。',
        '普通背景。'.repeat(1500) + '我希望以后给我的周报都用表格。',
        '帮我改一下这份周报。以后给我的周报都用表格。',
      ]) {
        a.drafts.setDraftText(id, input)
        a.store.sendMessage(id)
        await a.waitIdle()
      }
      const data = await a.assistantLibrary.readAssistantLibrary()
      return { notes: data.memories.map(x => x.text), requests: data.maintenance.requests }
    })
    assert.deepEqual(result, { notes: ['给我的周报都用表格'], requests: 0 })
  })
  await run(
    'automatic memory requires permission for each custom connection revision and counts its own usage',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('memory-maintenance-fixture')
        a.settings.setSearch(false)
        await a.assistantLibrary.saveMemory({ text: '偏好工程报告有目录', pinned: true })
        await a.seed([a.fixtures.session({ id: 'automatic-evidence', title: '工程报告' })])
        const original = window.fetch
        window.__memoryRequests = { regular: 0, background: 0 }
        window.__memorySystems = []
        window.fetch = async (url, init) => {
          if (['memory-fixture.invalid', 'changed.invalid'].includes(new URL(url).hostname)) {
            window.__memorySystems.push(JSON.parse(init.body).messages[0].content)
            return new Response(
              'data: {"choices":[{"delta":{"content":"收到偏好"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
              { headers: { 'Content-Type': 'text/event-stream' } }
            )
          }
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          const request = JSON.parse(init.body)
          if (String(request.system).startsWith('Extract only stable preferences')) {
            window.__memoryRequests.background++
            return a.response(
              JSON.stringify({
                items: [
                  {
                    preference: '喜欢目录简洁的工程报告',
                    evidence: [
                      { message: 0, quote: '目录写得清楚一点' },
                      { message: 1, quote: '简洁的目录' },
                    ],
                  },
                ],
              }),
              {
                input_tokens: 18,
                output_tokens: 9,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
              }
            )
          }
          window.__memoryRequests.regular++
          window.__memorySystems.push(request.system)
          return a.response('知道了。')
        }
        window.__sendMemoryEvidence = async (text) => {
          a.drafts.setDraftText('automatic-evidence', text)
          a.store.sendMessage('automatic-evidence')
          await a.waitIdle()
        }
        a.settingsDialog.openSettings('assistantSettings')
      })
      const toggle = page.getByRole('switch', { name: '自动记忆', exact: true })
      await toggle.click()
      await page.waitForFunction(
        () =>
          window.__audit.assistantLibrary.useAssistantLibrary.getState().data.automaticVersion === 2
      )
      await page.evaluate(async () => {
        window.__audit.settingsDialog.closeSettings()
        await window.__sendMemoryEvidence('看工程报告时我更想让目录写得清楚一点。')
        await window.__sendMemoryEvidence('读工程报告时，我喜欢先找到简洁的目录。')
      })
      await page.waitForFunction(
        () =>
          window.__audit.assistantLibrary.useAssistantLibrary.getState().data.activity.length === 1
      )
      const saved = await page.evaluate(() => ({
        requests: window.__memoryRequests,
        maintenance:
          window.__audit.assistantLibrary.useAssistantLibrary.getState().data.maintenance,
        last: window.__audit.assistantLibrary.useAssistantLibrary.getState().data.activity[0]
          ?.current.text,
      }))
      assert.equal(saved.last, '喜欢目录简洁的工程报告')
      assert.deepEqual(saved.requests, { regular: 2, background: 1 })
      assert.equal(saved.maintenance.requests, 1)
      assert.equal(saved.maintenance.input, 18)
      assert.equal(saved.maintenance.output, 9)
      const recorded = await page.evaluate(async () => {
        const a = window.__audit
        const session = await a.db.loadSession('automatic-evidence')
        const stats = await a.usage.collectUsage()
        const models = await a.usage.collectModelUsage()
        return {
          recorded: session.compressionUsage.filter(({ source }) => source === 'memory').length,
          total: stats.total.memoryRequests,
          chat: stats.sessions.find(({ id }) => id === session.id).memoryRequests,
          provider: models.flatMap(({ days, providerId }) =>
            days.filter(({ memoryRequests }) => memoryRequests > 0).map(() => providerId)),
        }
      })
      assert.deepEqual(recorded, { recorded: 1, total: 1, chat: 1, provider: ['deepseek'] })
      await page.evaluate(async () => {
        const a = window.__audit
        a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '记忆验收连接',
            url: 'https://memory-fixture.invalid/v1',
            apiKey: 'memory-fixture-key',
            model: 'fixture-model',
          },
          true
        )
        await window.__sendMemoryEvidence('整理工程报告。')
        a.settingsDialog.openSettings('assistantSettings')
      })
      const memoryBeforeOff = await page.evaluate(() => window.__memorySystems.slice())
      assert.equal(memoryBeforeOff.length, 3)
      for (const request of memoryBeforeOff.slice(0, 2)) assert.match(request, /偏好工程报告有目录/)
      assert.doesNotMatch(memoryBeforeOff[2], /偏好工程报告有目录/, 'unsolicited custom memory')
      await page.getByRole('button', { name: '记忆详情', exact: true }).click()
      await page.getByText('自动整理用量', { exact: true }).waitFor()
      await page.getByText('第三方连接使用记忆', { exact: true }).click()
      const provider = page.getByRole('switch', { name: /记忆验收连接/ })
      assert.equal(await provider.getAttribute('aria-checked'), 'false')
      await provider.click()
      await page.waitForFunction(() => window.__audit.assistantLibrary.useAssistantLibrary.getState().data.automaticAllowedConnections?.length === 1)
      const consent = await page.evaluate(async () => {
        const a = window.__audit
        const l = a.assistantLibrary
        const profile = a.providers.useProviders.getState().profiles.find(p => p.name === '记忆验收连接')
        const key = profile.id + ':' + profile.revision
        const permitted = k => l.canSendMemory(l.useAssistantLibrary.getState().data, k, 'automatic-evidence')
        const initial = permitted(key)
        a.settingsDialog.closeSettings()
        await window.__sendMemoryEvidence('继续整理工程报告。')
        const allowed = window.__memorySystems.at(-1)
        const changed = a.providers.saveProvider({ ...profile, url: 'https://changed.invalid/v1' }, true)
        const next = changed.id + ':' + changed.revision
        await window.__sendMemoryEvidence('核对项目报告。')
        const denied = !permitted(next) && window.__memorySystems.length === 5 &&
          !window.__memorySystems.at(-1).includes('偏好工程报告有目录')
        await l.setAutomaticMemoryProvider(changed.id, true, changed.revision)
        const revoked = !permitted(key) && permitted(next)
        await l.setAutomaticMemoryProvider(changed.id, false, changed.revision)
        return {initial, allowed, denied, revoked, off: !permitted(next)}
      })
      assert.match(consent.allowed, /偏好工程报告有目录/)
      assert.ok(consent.initial && consent.denied && consent.revoked && consent.off)
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('assistantSettings'))
      await toggle.click()
      await page.waitForFunction(
        () => !window.__audit.assistantLibrary.useAssistantLibrary.getState().data.enabled
      )
      await page.evaluate(async () => {
        window.__audit.settingsDialog.closeSettings()
        await window.__sendMemoryEvidence('再核对工程报告。')
      })
      const afterOff = await page.evaluate(() => ({
        system: window.__memorySystems.at(-1),
        count: window.__memorySystems.length,
        data: window.__audit.assistantLibrary.useAssistantLibrary.getState().data,
      }))
      assert.equal(afterOff.count, 6)
      assert.doesNotMatch(afterOff.system, /偏好工程报告有目录/)
      assert.equal(afterOff.data.grants.length, 0)
      assert.equal(afterOff.data.memories.length, 2)
      assert.equal(await page.getByRole('dialog', { name: '允许使用这些记忆？' }).count(), 0)
    }
  )

  await run('changing a DeepSeek key clears only its pending hints, including origin-qualified grants', async page => {
    const result = await page.evaluate(async () => {
      const { settings, client, assistantLibrary: library } = window.__audit
      settings.setApiKey('synthetic-first')
      await library.setAutomaticMemory(true)
      await library.setAutomaticMemoryProvider('custom-fixture', true, 'revision')
      const enqueue = (id, connection, kind) => library.addMemoryJob({
        id, messageId: id, sessionId: 'fixture', round: 1, kind, model: 'deepseek-flash',
        connection, createdAt: Date.now(),
      }, () => true)
      const official = 'deepseek:' + client.API_ORIGIN
      const ids = async () => (await library.readAssistantLibrary()).jobs.map(j => j.id).sort()
      await enqueue('official', official, 'hint')
      await enqueue('other', 'custom-fixture:revision', 'hint')
      await enqueue('decision', official, 'decision')
      const before = await ids()
      settings.setApiKey('synthetic-first')
      const unchanged = await ids()
      settings.setApiKey('synthetic-second')
      const after = await ids()
      await enqueue('another', official, 'hint')
      settings.setApiKey(null)
      const removed = await ids()
      return { before, unchanged, after, removed }
    })
    assert.deepEqual(result.before, ['decision', 'official', 'other'])
    assert.deepEqual(result.unchanged, result.before)
    assert.deepEqual(result.after, ['decision', 'other'])
    assert.deepEqual(result.removed, result.after)
  })

  await run('automatic memory resumes once after returning from the background and respects the shared request cooldown', async (page) => {
    const waitForDiagnostic = (name) => page.evaluate(async (name) => {
      const timeout = Date.now() + 25000
      while (Date.now() < timeout) {
        if ((await window.__audit.diagnostics.readDiagnosticLogs()).events.some(e => e.event === name)) return
        await new Promise(resolve => setTimeout(resolve, 150))
      }
      throw new Error('Missing diagnostic event ' + name)
    }, name)
    await page.evaluate(async () => {
      const a = window.__audit
      await a.seed([a.fixtures.session({id: 'background-memory'})])
      await a.assistantLibrary.setAutomaticMemory(true)
      a.settings.setApiKey('synthetic-background-memory')
      a.settings.setSearch(false)
      let calls = 0
      window.fetch = async (_url, init) => {
        if (String(JSON.parse(init.body).system).startsWith('Extract only stable preferences')) {
          calls++
          return a.response('{"items":[]}')
        }
        return a.response('收到。')
      }
      window.__memoryCalls = () => calls
      const request = indexedDB.open('freeseek-assistants')
      const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
      const tx = db.transaction('state', 'readwrite')
      const store = tx.objectStore('state'), get = store.get('library')
      get.onsuccess = () => store.put({ ...get.result, maintenance: { requests: 0, input: 0, output: 0, lastAt: Date.now() - 50000 } }, 'library')
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
      db.close()
      for (const text of ['核对图纸时，我喜欢先看总表。','对照图纸时，我更想先看总表。']) {
        a.drafts.setDraftText('background-memory', text)
        a.store.sendMessage('background-memory')
        await a.waitIdle()
      }
      Object.defineProperty(document, 'hidden', {configurable:true, value:true})
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitForDiagnostic('assistant.memory-maintenance.deferred')
    assert.equal(await page.evaluate(() => window.__memoryCalls()), 0)
    await page.evaluate(() => {
      delete document.hidden
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await waitForDiagnostic('assistant.memory-maintenance.completed')
    const observed = await page.evaluate(async () => {
      const a=window.__audit
      const library = await a.assistantLibrary.readAssistantLibrary()
      const events = (await a.diagnostics.readDiagnosticLogs()).events
      return {requests:library.maintenance.requests, notes:library.memories.length, calls:window.__memoryCalls(), cooldown:events.some(e => e.details.reason === 'cooldown')}
    })
    assert.deepEqual(observed,{requests:1, notes:0, calls:1, cooldown:true})
  })

  await run(
    'assistant automatic memory saves, revises and undoes durable preferences without confirmation',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('memory-review-fixture')
        a.settings.setSearch(false)
        await a.seed([a.fixtures.session({ id: 'memory-auto-review', title: '验收报告' })])
        let requests = 0
        const original = window.fetch
        window.fetch = async (url, init) => {
          if (!new URL(url).pathname.endsWith('/anthropic/v1/messages')) return original(url, init)
          requests++
          return a.response('收到。')
        }
        window.__autoMemoryRequestCount = () => requests
        window.__sendPreference = async (text) => {
          a.drafts.setDraftText('memory-auto-review', text)
          a.store.sendMessage('memory-auto-review')
          await a.waitIdle()
        }
        await window.__sendPreference('以后验收报告用 Word')
        a.settingsDialog.openSettings('assistantSettings')
      })
      const automatic = page.getByRole('switch', { name: '自动记忆' })
      assert.equal(await automatic.getAttribute('aria-checked'), 'false')
      assert.equal(
        await page.evaluate(
          () => window.__audit.assistantLibrary.useAssistantLibrary.getState().data.memories.length
        ),
        0
      )
      await automatic.click()
      await page.waitForFunction(
        () => window.__audit.assistantLibrary.useAssistantLibrary.getState().data.automatic
      )
      await page.evaluate(async () => {
        window.__audit.settingsDialog.closeSettings()
        await window.__sendPreference('以后验收报告用 Word')
      })
      await page.waitForFunction(
        () =>
          window.__audit.assistantLibrary.useAssistantLibrary.getState().data.memories[0]?.text ===
          '验收报告用 Word'
      )
      const prior = await page.evaluate(
        () => window.__audit.assistantLibrary.useAssistantLibrary.getState().data.memories[0]
      )
      await page.evaluate(async () => {
        await window.__sendPreference('以后改用 Markdown')
        await window.__sendPreference('这次发 PDF')
        window.__audit.settingsDialog.openSettings('assistantSettings')
      })
      await page.waitForFunction(
        () =>
          window.__audit.assistantLibrary.useAssistantLibrary.getState().data.activity.length === 2
      )
      const after = await page.evaluate(
        () => window.__audit.assistantLibrary.useAssistantLibrary.getState().data
      )
      assert.equal(after.memories.length, 1)
      assert.equal(after.memories[0].id, prior.id)
      assert.equal(after.memories[0].text, '验收报告用 Markdown')
      assert.equal(after.activity[0].round, 3)
      assert.equal(await page.evaluate(() => window.__autoMemoryRequestCount()), 4)
      await page.getByRole('button', { name: /最近记住了什么/ }).click()
      await page.getByRole('button', { name: /验收报告用 Markdown/ }).click()
      await page.getByRole('button', { name: '查看来源', exact: true }).click()
      await page.getByTestId('settings-scroll').getByText('以后改用 Markdown', { exact: true }).waitFor()
      await page.getByRole('button', { name: '撤销这次记忆', exact: true }).click()
      await page.waitForFunction(
        () =>
          window.__audit.assistantLibrary.useAssistantLibrary.getState().data.memories[0]?.text ===
          '验收报告用 Word'
      )
      assert.equal((await page.getByText(/已撤销/).count()) > 0, true)
    }
  )

  await run(
    'assistant settings creates local memory and selects a saved Agent from the welcome page',
    async (page) => {
      await page.evaluate(() => window.__audit.settingsDialog.openSettings())
      await page.getByRole('button', { name: /记忆与 Agent/, exact: true }).click()
      const enabled = page.getByRole('switch', { name: '自动记忆' })
      await enabled.waitFor()
      assert.equal(await enabled.getAttribute('aria-checked'), 'false')
      await enabled.click()
      await page.waitForFunction(
        () => window.__audit.assistantLibrary.useAssistantLibrary.getState().data.enabled
      )
      await page.getByRole('button', { name: /管理记忆/ }).click()
      await page.getByRole('button', { name: '添加记忆', exact: true }).click()
      const editor = page.getByRole('dialog', { name: '添加记忆', exact: true })
      await editor
        .getByRole('textbox', { name: /记忆内容/ })
        .fill('整理公开资料时先给结论，再列出处。')
      await editor.getByRole('button', { name: '保存', exact: true }).click()
      await page.getByRole('button', { name: /整理公开资料时先给结论/ }).waitFor()
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('agents'))
      await page.getByRole('button', { name: /资料查证/ }).click()
      assert.equal(
        await page.getByRole('textbox', { name: '名称', exact: true }).inputValue(),
        '资料查证'
      )
      await page.getByRole('button', { name: '保存', exact: true }).click()
      await page
        .locator('[data-settings-page="agents"] [data-settings-target="agentEdit"]')
        .getByText('资料查证', { exact: true })
        .waitFor()
      if (process.env.FREESEEK_ASSISTANT_PREVIEWS) {
        await page.screenshot({
          path: 'tmp/regression/assistant-agents-' + page.viewportSize().width + '.png',
        })
      }
      await page.evaluate(() => window.__audit.settingsDialog.closeSettings())
      await page.getByRole('button', { name: /选择助手/ }).click()
      await page.getByRole('option', { name: /资料查证/ }).click()
      assert.equal(
        await page.evaluate(() => window.__audit.store.useChatStore.getState().draftAgent.name),
        '资料查证'
      )
    }
  )

  await run(
    'assistant saves a selected message as local memory with its conversation reference',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        await a.assistantLibrary.setMemoryEnabled(true)
        await a.seed([
          a.fixtures.session({
            id: 'memory-source',
            messages: [a.fixtures.user('source-message', '验收偏好：先给结论，再说明核对依据。')],
          }),
        ])
      })
      await page.getByRole('button', { name: '保存为记忆', exact: true }).click()
      const editor = page.getByRole('dialog', { name: '添加记忆', exact: true })
      assert.equal(
        await editor.getByRole('textbox', { name: '记忆内容' }).inputValue(),
        '验收偏好：先给结论，再说明核对依据。'
      )
      await editor.getByRole('button', { name: '保存', exact: true }).click()
      await editor.waitFor({ state: 'hidden' })
      const note = await page.evaluate(
        async () => (await window.__audit.assistantLibrary.readAssistantLibrary()).memories[0]
      )
      assert.deepEqual(note.source, { sessionId: 'memory-source', messageId: 'source-message' })
    }
  )

  await run(
    'assistant memory confirms the destination and keeps Agent and conversation scopes isolated',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('fixture-key')
        a.settings.setSearch(true)
        const spec = {
          prompt: 'Review the request from the current user.',
          model: null,
          search: false,
          attachments: true,
          memory: 'private',
        }
        const agent = await a.assistantLibrary.saveAgent({ ...spec, name: '查证甲' })
        const other = await a.assistantLibrary.saveAgent({ ...spec, name: '查证乙' })
        await a.assistantLibrary.saveMemory({
          text: '独立范围：公开资料统一用表格。',
          pinned: true,
        })
        await a.assistantLibrary.saveMemory({
          text: '华南工程验收分三项核对。',
          agentId: agent.id,
          pinned: false,
        })
        await a.assistantLibrary.saveMemory({
          text: '华南工程的另一份专属内容。',
          agentId: other.id,
          pinned: true,
        })
        await a.assistantLibrary.setMemoryEnabled(true)
        const fetcher = window.fetch
        const calls = []
        window.fetch = async (input, init) => {
          if (String(input).endsWith('/anthropic/v1/messages')) {
            calls.push(JSON.parse(init.body))
            return a.response('已整理。')
          }
          return fetcher(input, init)
        }
        window.__assistantFixture = { calls, agent }
        a.store.setSessionAgent(null, agent)
        a.drafts.setDraftText(null, '请核对华南工程验收。')
        a.store.sendMessage(null)
      })
      const prompt = page.getByRole('dialog', { name: '允许使用这些记忆？' })
      await prompt.getByText('华南工程验收分三项核对。', { exact: true }).waitFor()
      assert.equal(await prompt.getByText(/公开资料统一/).count(), 0)
      assert.equal(await prompt.getByText(/另一份专属/).count(), 0)
      assert.equal(await page.evaluate(() => window.__assistantFixture.calls.length), 0)
      if (process.env.FREESEEK_ASSISTANT_PREVIEWS) {
        await page.screenshot({
          path: 'tmp/regression/assistant-consent-' + page.viewportSize().width + '.png',
        })
      }
      await prompt.getByRole('button', { name: '仅本对话', exact: true }).click()
      const first = await page.evaluate(async () => {
        const a = window.__audit
        await a.waitIdle()
        const { calls } = window.__assistantFixture
        const state = a.store.useChatStore.getState()
        const session = state.sessionCache[state.activeId]
        return { request: calls[0], memory: session.messages.at(-1).memoryUse }
      })
      assert.match(first.request.system, /华南工程验收分三项/)
      assert.doesNotMatch(first.request.system, /另一份专属|公开资料统一/)
      assert.equal(first.request.tools, undefined)
      assert.equal(first.memory.references.length, 1)
      assert.ok(first.memory.tokens <= 800)
      await page.evaluate(() => {
        const a = window.__audit
        a.store.newChat()
        a.store.setSessionAgent(null, window.__assistantFixture.agent)
        a.drafts.setDraftText(null, '继续核对华南工程。')
        a.store.sendMessage(null)
      })
      await prompt.waitFor()
      await prompt.getByRole('button', { name: '本次跳过', exact: true }).click()
      await page.evaluate(() => window.__audit.waitIdle())
      assert.doesNotMatch(
        await page.evaluate(() => window.__assistantFixture.calls.at(-1).system),
        /验收分三项/
      )
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('assistantSettings'))
      await page.getByRole('button', { name: '记忆详情', exact: true }).click()
      await page.getByText('自动整理用量', { exact: true }).waitFor()
      assert.equal(await page.getByRole('switch').count(), 0)
      assert.equal(
        await page.getByRole('button', { name: '已授权的模型连接', exact: true }).getAttribute('aria-expanded'),
        'false'
      )
      assert.ok(
        await page.evaluate(() => {
          const a = window.__audit
          const { sessionId } = a.assistantLibrary.useAssistantLibrary.getState().data.grants[0]
          return a.store.useChatStore.getState().sessions.some(({ id }) => id === sessionId)
        })
      )
    }
  )

  await run(
    'assistant memory suggestions stay local until saved and replacing a note keeps its pin',
    async (page) => {
      await page.setViewportSize({ width: 320, height: 680 })
      await page.evaluate(async () => {
        const a = window.__audit
        window.__memoryPrior = await a.assistantLibrary.saveMemory({
          text: '报告模板固定采用蓝色分栏。',
          pinned: true,
        })
        await a.assistantLibrary.setMemoryEnabled(true)
        await a.seed([
          a.fixtures.session({
            id: 'memory-suggestion-source',
            title: '报告排版讨论',
            messages: [
              a.fixtures.user(
                'memory-suggestion-message',
                '我们今天先完成样例。请记住：报告模板固定采用蓝色分栏，标题居中。'
              ),
            ],
          }),
        ])
      })
      await page.getByRole('button', { name: '保存为记忆', exact: true }).click()
      const dialog = page.getByRole('dialog')
      const suggestion = dialog.getByRole('button', {
        name: '报告模板固定采用蓝色分栏，标题居中',
        exact: true,
      })
      await suggestion.click()
      assert.equal(
        await dialog.getByRole('textbox', { name: '记忆内容' }).inputValue(),
        '报告模板固定采用蓝色分栏，标题居中'
      )
      assert.equal(await suggestion.getAttribute('aria-pressed'), 'true')
      assert.deepEqual(
        await page.evaluate(async () =>
          (await window.__audit.assistantLibrary.readAssistantLibrary()).memories.map(
            ({ text }) => text
          )
        ),
        ['报告模板固定采用蓝色分栏。']
      )
      if (process.env.FREESEEK_ASSISTANT_PREVIEWS) {
        await page.screenshot({ path: 'tmp/regression/assistant-memory-suggestion-320.png' })
      }
      await dialog.getByRole('button', { name: '用当前内容更新这条', exact: true }).click()
      await dialog.getByText('将更新这条记忆', { exact: true }).waitFor()
      assert.equal(
        await dialog.getByRole('switch', { name: '在每轮优先引用' }).getAttribute('aria-checked'),
        'true'
      )
      await dialog.getByRole('button', { name: '保存', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      const saved = await page.evaluate(async () => {
        const snapshot = await window.__audit.assistantLibrary.readAssistantLibrary()
        const prior = window.__memoryPrior
        return { memories: snapshot.memories, prior }
      })
      assert.equal(saved.memories.length, 1)
      assert.equal(saved.memories[0].id, saved.prior.id)
      assert.notEqual(saved.memories[0].revision, saved.prior.revision)
      assert.equal(saved.memories[0].pinned, true)
      assert.deepEqual(saved.memories[0].source, {
        sessionId: 'memory-suggestion-source',
        messageId: 'memory-suggestion-message',
      })
      await page.evaluate(() => window.__audit.settingsDialog.openSettings('memories'))
      const pinned = page.getByText('置顶记忆', { exact: true })
      await pinned.waitFor()
      await page.getByRole('button', { name: /报告模板固定采用.*报告排版讨论/ }).waitFor()
      if (process.env.FREESEEK_ASSISTANT_PREVIEWS) {
        await page.getByText('已更新记忆', { exact: true }).waitFor({ state: 'hidden' })
        await page.emulateMedia({ reducedMotion: 'reduce' })
        await page.evaluate(async () => {
          const lib = window.__audit.assistantLibrary
          await lib.saveMemory({ text: '设备验收清单应包含原始数据和核对依据。', pinned: false })
          await lib.saveMemory({ text: '预算讨论统一使用月度汇总表。', pinned: false })
        })
        for (const theme of ['light', 'dark']) {
          await page.evaluate((theme) => window.__audit.settings.setThemePreference(theme), theme)
          await page.waitForFunction(
            (theme) => document.body.classList.contains('dark') === (theme === 'dark'),
            theme
          )
          for (const [width, height] of [
            [320, 680],
            [390, 844],
            [1366, 900],
          ]) {
            await page.setViewportSize({ width, height })
            await page.screenshot({
              path: 'tmp/regression/assistant-memory-list-' + theme + '-' + width + '.png',
            })
          }
        }
      }
      await page.getByRole('button', { name: '记忆与 Agent 备份', exact: true }).click()
      await page.getByRole('button', { name: '导出配置', exact: true }).waitFor()
    }
  )

  await run(
    'assistant memory ranks durable context and reads the latest text only for a clear follow-up',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { assistantLibrary: library, assistantMemory: memory } = window.__audit
        const shared = await library.saveMemory({
          text: '设备验收规范引用原始数据。',
          pinned: false,
        })
        const pinned = await library.saveMemory({
          text: '先给结论，再写依据。',
          pinned: true,
        })
        const privateNote = await library.saveMemory({
          text: '设备验收规范要求保留序列号。',
          agentId: 'test-agent',
          pinned: false,
        })
        const all = (await library.readAssistantLibrary()).memories
        const recall = (query, history = [], scope, maxTokens = 800) =>
          memory.selectMemories(all, query, scope, maxTokens, history).map(({ id }) => id)
        return {
          pinned: pinned.id,
          shared: shared.id,
          privateNote: privateNote.id,
          direct: recall('请整理设备验收规范。'),
          oneOverlap: recall('验收视频怎么搭配音乐？'),
          followUp: recall('接着写。', ['请整理设备验收规范。']),
          newTopic: recall('今天有什么新闻？', ['请整理设备验收规范。']),
          lateTopic: recall('无关文字。'.repeat(900) + '最后请整理设备验收规范。'),
          isolated: recall('请整理设备验收规范。', [], {
            agentId: 'test-agent',
            memory: 'private',
          }),
          overflow: recall('请整理设备验收规范。', [], undefined, 8),
        }
      })
      assert.deepEqual(result.direct, [result.pinned, result.shared])
      assert.deepEqual(result.oneOverlap, [result.pinned])
      assert.deepEqual(result.followUp, [result.pinned, result.shared])
      assert.deepEqual(result.newTopic, [result.pinned])
      assert.deepEqual(result.lateTopic, [result.pinned, result.shared])
      assert.deepEqual(result.isolated, [result.privateNote])
      assert.deepEqual(result.overflow, [])
    }
  )

  await run(
    'assistant memory history restore keeps reference snapshots and removes stale chat grants',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const library = a.assistantLibrary
        const note = await library.saveMemory({
          text: '合成记忆正文',
          source: { sessionId: 'restore-memory', messageId: 'restore-question' },
          pinned: true,
        })
        const scope = { id: 'restore-agent', name: '合成 Agent' }
        const agent = { ...scope, search: false, attachments: true, memory: 'private' }
        const memoryUse = { references: [{ id: note.id, revision: note.revision }], tokens: 110 }
        const session = a.fixtures.session({
          id: 'restore-memory',
          mode: 'agent',
          agent: scope,
          memoryPaused: true,
          messages: [
            a.fixtures.user('restore-question', '合成问句'),
            a.fixtures.assistant('restore-reply', '合成回答', {
              agent,
              memoryUse,
              memoryReadFailed: true,
            }),
          ],
        })
        await a.seed([session])
        await library.setMemoryEnabled(true)
        await library.allowMemory({
          connection: 'fixture-a',
          name: '仅此会话',
          sessionId: session.id,
        })
        await library.allowMemory({ connection: 'fixture-b', name: '已授权连接' })
        const { name, blob } = await a.backup.exportHistory()
        await a.backup.importHistory(
          new File([blob], name, { type: 'application/zip' }),
          undefined,
          async () => new Set([session.id])
        )
        const restored = await a.db.loadSession(session.id)
        const memory = await library.readAssistantLibrary()
        return {
          sessionPaused: restored.memoryPaused,
          scope: restored.agent,
          agent: restored.messages[1].agent,
          use: restored.messages[1].memoryUse,
          failed: restored.messages[1].memoryReadFailed,
          expected: { scope, agent, memoryUse, source: note.source },
          source: memory.memories[0].source,
          grants: memory.grants.map(({ name }) => name),
        }
      })
      assert.equal(result.sessionPaused, true)
      assert.equal(result.failed, true)
      assert.deepEqual(result.scope, result.expected.scope)
      assert.deepEqual(result.agent, result.expected.agent)
      assert.deepEqual(result.use, result.expected.memoryUse)
      assert.deepEqual(result.source, result.expected.source)
      assert.deepEqual(result.grants, ['已授权连接'])
    }
  )

  await run(
    'assistant memory removes chat links and permissions without discarding retained notes or duplicating imports',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        const library = a.assistantLibrary
        const keepSession = a.fixtures.session({ id: 'retain-memory' })
        const removeSession = a.fixtures.session({ id: 'discard-memory' })
        await a.seed([keepSession, removeSession])
        await library.setMemoryEnabled(true)
        await library.allowMemory({
          connection: 'fixture',
          name: '样例连接',
          sessionId: keepSession.id,
        })
        await library.allowMemory({
          connection: 'fixture',
          name: '样例连接',
          sessionId: removeSession.id,
        })
        const keep = await library.saveMemory({
          text: '技术文件使用 UTF-8。',
          pinned: true,
          source: { sessionId: keepSession.id, messageId: 'retain-source' },
        })
        await library.saveMemory({
          text: '临时记忆',
          pinned: false,
          source: { sessionId: removeSession.id, messageId: 'discard-source' },
        })
        const first = await a.store.removeSession(keepSession.id)
        const intermediate = await library.readAssistantLibrary()
        const second = await a.store.removeSession(removeSession.id, { deleteLinkedMemory: true })
        const revised = await library.readAssistantLibrary()
        const imported = {
          format: 'freeseek-assistants',
          version: 1,
          agents: [],
          memories: [
            { ...keep, id: 'same-content', text: ' 技术文件使用  ＵＴＦ-８。 ' },
            {
              ...keep,
              id: 'new-memory',
              revision: 'new-revision',
              text: '新条目',
              source: undefined,
            },
          ],
        }
        const backup = await library.readAssistantBackup(
          new File([JSON.stringify(imported)], 'synthetic.json')
        )
        await library.importAssistantBackup(backup, false)
        const final = await library.readAssistantLibrary()
        return {
          first,
          second,
          keepId: keep.id,
          grantsAfterFirst: intermediate.grants.map(({ sessionId }) => sessionId),
          retained: revised.memories,
          grants: final.grants,
          notes: final.memories.map(({ id, revision }) => ({ id, revision })),
        }
      })
      assert.equal(result.first, true)
      assert.equal(result.second, true)
      assert.deepEqual(result.grantsAfterFirst, ['discard-memory'])
      assert.equal(result.retained.length, 1)
      assert.equal(result.retained[0].source, undefined)
      assert.equal(result.retained[0].id, result.keepId)
      assert.equal(result.retained[0].pinned, true)
      assert.deepEqual(result.grants, [])
      assert.deepEqual(
        result.notes.map(({ id }) => id),
        [result.keepId, 'new-memory']
      )
      assert.equal(result.notes[1].revision, 'new-revision')
    }
  )

  await run(
    'assistant model stays pinned and provider tools and historical attachments obey the Agent policy',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('fixture-key')
        const provider = a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          name: '模拟连接',
          protocol: 'openai',
          url: 'https://assistant.example.test/v1',
          apiKey: 'provider-fixture',
          model: 'fixture-model',
          extraBody: { tools: [{ type: 'web_search' }], tool_choice: 'required' },
        })
        const agent = await a.assistantLibrary.saveAgent({
          name: '仅文本 Agent',
          prompt: 'Run the requested task.',
          search: false,
          attachments: false,
          model: { providerId: provider.id, model: provider.model },
          memory: 'off',
        })
        const session = a.fixtures.session({
          agent,
          messages: [
            a.fixtures.user('old-question', 'Previous question', {
              files: [
                {
                  id: 'old-file',
                  name: 'historical-private-file.txt',
                  serverId: 'file-api-old',
                  size: 19,
                  mimeType: 'text/plain',
                  isImage: false,
                },
              ],
            }),
            a.fixtures.assistant('old-reply', 'Previous answer'),
          ],
        })
        await a.seed(
          [session],
          [{ id: 'old-file', blob: new Blob(['historical sentinel'], { type: 'text/plain' }) }]
        )
        const requests = []
        window.__pinnedAgentRequests = requests
        const fetcher = window.fetch
        window.fetch = async (input, init) => {
          if (String(input).includes('assistant.example.test')) {
            requests.push(JSON.parse(init.body))
            return new Response(
              'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
              { headers: { 'content-type': 'text/event-stream' } }
            )
          }
          return fetcher(input, init)
        }
        a.drafts.addDraftFiles(session.id, [new File(['CURRENT'], 'current.txt')], '', {
          selection: agent.model,
          deferUpload: true,
        })
        a.drafts.setDraftText(session.id, 'Check this.')
        const blocked = a.store.sendMessage(session.id)
        for (const attachment of a.drafts.getDraft(session.id).attachments) {
          a.drafts.removeDraftAttachment(session.id, attachment.id)
        }
        const sent = a.store.sendMessage(session.id)
        await a.waitIdle()
        await a.assistantLibrary.saveAgent({ ...agent, attachments: true }, agent)
        a.drafts.addDraftFiles(
          session.id,
          [new File(['CURRENT FILE SENTINEL'], 'current.txt')],
          '',
          {
            selection: agent.model,
            deferUpload: true,
          }
        )
        a.drafts.setDraftText(session.id, 'Check the current file.')
        const sentFile = a.store.sendMessage(session.id)
        await a.waitIdle()
        const state = a.store.useChatStore.getState()
        return {
          blocked,
          sent,
          sentFile,
          requests,
          active: a.providers.useProviders.getState().selection,
          preserved: state.sessionCache[session.id].messages[0].files[0].name,
          reply: state.sessionCache[session.id].messages.at(-1).status,
        }
      })
      assert.equal(result.blocked, false)
      assert.equal(result.sent, true)
      assert.equal(result.sentFile, true)
      assert.equal(result.active.providerId, 'deepseek')
      assert.equal(result.reply, 'done')
      assert.equal(result.requests.length, 2)
      assert.equal(result.requests[0].model, 'fixture-model')
      assert.equal(result.requests[0].tools, undefined)
      assert.equal(result.requests[0].tool_choice, undefined)
      assert.doesNotMatch(
        JSON.stringify(result.requests),
        /historical-private|historical sentinel|file-api-old/
      )
      assert.match(JSON.stringify(result.requests[1]), /CURRENT FILE SENTINEL/)
      assert.equal(result.preserved, 'historical-private-file.txt')
      await page.getByRole('button', { name: '编辑消息', exact: true }).last().click()
      await page
        .getByRole('textbox', { name: '编辑消息', exact: true })
        .fill('Edited using the pinned model.')
      await page
        .getByRole('button', { name: '发送', exact: true })
        .filter({ hasText: '发送' })
        .click()
      await page.waitForFunction(() => window.__pinnedAgentRequests.length === 3)
      assert.equal(
        await page.evaluate(() => window.__pinnedAgentRequests[2].model),
        'fixture-model'
      )
    }
  )

  await run('assistant memory protects short fragments from independent search and pausing restores search', async (page) => {
    const result = await page.evaluate(async () => {
      const a = window.__audit
      const provider = a.providers.saveProvider(
        {
          ...a.providers.emptyProfile(),
          name: '模拟模型',
          protocol: 'openai',
          url: 'https://memory-search.example.test/v1',
          apiKey: 'fixture-model-key',
          model: 'fixture-model',
        },
        true
      )
      a.settings.saveThirdPartySearch({
        enabled: true,
        keySource: 'separate',
        apiKey: 'fixture-search-key',
      })
      a.settings.setThirdPartySearchOn(true)
      const privateFragment = '12025550123'
      const note = '合成项目的联络号码是 ' + privateFragment
      await a.assistantLibrary.saveMemory({ text: note, pinned: true })
      await a.assistantLibrary.setMemoryEnabled(true)
      await a.assistantLibrary.allowMemory({
        connection: provider.id + ':' + provider.revision,
        name: provider.name,
      })
      const sessions = [
        a.fixtures.session({ id: 'memory-search-on' }),
        a.fixtures.session({ id: 'memory-search-paused', memoryPaused: true }),
      ]
      await a.seed(sessions)
      const searchQueries = []
      const modelTurns = []
      const fetchBefore = window.fetch
      window.fetch = async (url, init) => {
        const endpoint = new URL(url)
        if (endpoint.pathname.endsWith('/v1/tools/search')) {
          searchQueries.push(JSON.parse(init.body).query)
          return Response.json({ results: [{ title: '测试结果', url: 'https://example.test/public' }] })
        }
        if (endpoint.hostname !== 'memory-search.example.test') return fetchBefore(url, init)
        const body = JSON.parse(init.body)
        const recalled = JSON.stringify(body.messages[0]).includes(note)
        const offersSearch = Boolean(
          body.tools?.some((tool) => tool.function?.name === 'freeseek_web_search')
        )
        const hasSearchResult = body.messages.some((message) => message.role === 'tool')
        if (!hasSearchResult) modelTurns.push({ recalled, offersSearch })
        const calls = offersSearch && !hasSearchResult
        const delta = calls
          ? {
              tool_calls: [{
                index: 0,
                id: 'fixture-search-call',
                type: 'function',
                function: {
                  name: 'freeseek_web_search',
                  arguments: JSON.stringify({
                    query: recalled ? privateFragment : '公开验收清单',
                    count: 1,
                  }),
                },
              }],
            }
          : { content: '已回答。' }
        const event = { choices: [{ delta, finish_reason: calls ? 'tool_calls' : 'stop' }] }
        return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      }
      const replies = []
      for (const session of sessions) {
        a.drafts.setDraftText(session.id, '查询项目的公开验收信息。')
        const sent = a.store.sendMessage(session.id)
        await a.waitIdle()
        const reply = a.store.useChatStore.getState().sessionCache[session.id].messages.at(-1)
        replies.push({
          sent,
          status: reply?.status,
          searches: reply?.usage?.standalone_search_requests ?? 0,
        })
      }
      return { modelTurns, searchQueries, replies }
    })
    assert.deepEqual(result, {
      modelTurns: [{ recalled: true, offersSearch: false }, { recalled: false, offersSearch: true }],
      searchQueries: ['公开验收清单'],
      replies: [{ sent: true, status: 'done', searches: 0 }, { sent: true, status: 'done', searches: 1 }],
    })
  })

  await run(
    'assistant memory yields to a rejected context budget and keeps history retry metadata clean',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit
        a.settings.setApiKey('fixture-key')
        await a.assistantLibrary.saveMemory({ text: '对账日期以样例约定为准。', pinned: true })
        await a.assistantLibrary.setMemoryEnabled(true)
        await a.assistantLibrary.allowMemory({
          connection: 'deepseek:' + a.client.API_ORIGIN,
          name: 'DeepSeek',
        })
        const requests = []
        const fetcher = window.fetch
        window.fetch = async (input, init) => {
          if (String(input).endsWith('/anthropic/v1/messages')) {
            requests.push(JSON.parse(init.body))
            if (requests.length === 1) {
              return new Response(
                JSON.stringify({ error: { message: 'Maximum context length exceeded' } }),
                { status: 400 }
              )
            }
            return a.response('没有附加记忆也可以继续。')
          }
          return fetcher(input, init)
        }
        a.drafts.setDraftText(null, '请对账。')
        a.store.sendMessage(null)
        await a.waitIdle()
        const state = a.store.useChatStore.getState()
        const session = state.sessionCache[state.activeId]
        a.store.newChat()
        a.store.setSessionMemoryPaused(null, true)
        a.drafts.setDraftText(null, '私密的首次对话。')
        a.store.sendMessage(null)
        await a.waitIdle()
        const updated = a.store.useChatStore.getState()
        return {
          requests,
          status: session.messages.at(-1).status,
          memory: session.messages.at(-1).memoryUse,
          paused: updated.sessionCache[updated.activeId].memoryPaused,
        }
      })
      assert.equal(result.requests.length, 3)
      assert.match(result.requests[0].system, /对账日期以样例/)
      assert.doesNotMatch(result.requests[1].system, /对账日期以样例/)
      assert.doesNotMatch(result.requests[2].system, /对账日期以样例/)
      assert.equal(result.paused, true)
      assert.equal(result.status, 'done')
      assert.equal(result.memory, undefined)
    }
  )

  await run(
    'assistant memory asks again after endpoint changes and dismisses a stopped request',
    async (page) => {
      await page.evaluate(async () => {
        const a = window.__audit
        const provider = a.providers.saveProvider(
          {
            ...a.providers.emptyProfile(),
            name: '测试连接',
            url: 'https://first.example.test/v1',
            protocol: 'openai',
            model: 'test-model',
            apiKey: 'provider-fixture',
          },
          true
        )
        await a.assistantLibrary.saveMemory({ text: '项目纪要使用甲类格式。', pinned: true })
        await a.assistantLibrary.setMemoryEnabled(true)
        await a.assistantLibrary.allowMemory({
          connection: provider.id + ':' + provider.revision,
          name: provider.name,
        })
        const calls = []
        const fetcher = window.fetch
        window.fetch = async (input, init) => {
          if (String(input).includes('.example.test/v1/chat/completions')) {
            calls.push(JSON.parse(init.body))
            return new Response(
              'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
              { headers: { 'content-type': 'text/event-stream' } }
            )
          }
          return fetcher(input, init)
        }
        window.__assistantRequests = calls
        a.drafts.setDraftText(null, '请准备项目纪要。')
        a.store.sendMessage(null)
        await a.waitIdle()
        a.providers.saveProvider({ ...provider, url: 'https://second.example.test/v1' }, true)
        a.store.newChat()
        a.drafts.setDraftText(null, '请准备另一份项目纪要。')
        a.store.sendMessage(null)
      })
      const dialog = page.getByRole('dialog', { name: '允许使用这些记忆？' })
      await dialog.getByText(/second\.example\.test/).waitFor()
      const count = await page.evaluate(() => {
        const a = window.__audit
        a.store.stopReply(a.store.useChatStore.getState().activeId)
        return window.__assistantRequests.length
      })
      await dialog.waitFor({ state: 'hidden' })
      await page.evaluate(() => window.__audit.waitIdle())
      assert.equal(count, 1)
      assert.equal(await page.evaluate(() => window.__assistantRequests.length), 1)
    }
  )

  for (const ui of [
    {
      locale: 'zh-CN',
      details: '记忆详情',
      grants: '已授权的模型连接',
      chatScope: (title) => '仅此对话 · ' + title,
      allScope: '此连接的所有对话',
      revoke: (name, scope) => '撤回 ' + name + ' 的授权（' + scope + '）',
      permission: '允许使用这些记忆？',
      skip: '本次跳过',
      auto: '自动记忆',
    },
    {
      locale: 'en-US',
      details: 'Memory details',
      grants: 'Approved connections',
      chatScope: (title) => 'This chat only · ' + title,
      allScope: 'All chats on this connection',
      revoke: (name, scope) => 'Revoke access for ' + name + ' (' + scope + ')',
      permission: 'Allow these memories?',
      skip: 'Skip for now',
      auto: 'Automatic memory',
    },
  ]) {
    await run('legacy memory access revocation preserves other scopes in ' + ui.locale, async (page) => {
      const { scoped, whole } = await page.evaluate(async (locale) => {
        const a = window.__audit
        a.settings.setLocale(locale)
        await a.seed([
          a.fixtures.session({ id: 'scoped-a', title: 'Review A', rootMessageId: null }),
          a.fixtures.session({ id: 'scoped-b', title: 'Review B', rootMessageId: null }),
        ])
        const provider = (name, host) => a.providers.saveProvider({
          ...a.providers.emptyProfile(),
          name,
          url: 'https://' + host + '.example.test/v1',
          protocol: 'openai',
          model: 'test-model',
          apiKey: 'synthetic-memory-grant',
        }, false)
        const scoped = provider('Scoped provider', 'scoped')
        const whole = provider('Connection provider', 'connection')
        await a.assistantLibrary.saveMemory({
          text: 'Use the sample project review headings.',
          pinned: true,
        })
        await a.assistantLibrary.setMemoryEnabled(true)
        for (const sessionId of ['scoped-a', 'scoped-b']) {
          await a.assistantLibrary.allowMemory({
            connection: scoped.id + ':' + scoped.revision,
            name: scoped.name,
            sessionId,
          })
        }
        await a.assistantLibrary.allowMemory({
          connection: whole.id + ':' + whole.revision,
          name: whole.name,
        })
        await a.assistantLibrary.allowMemory({
          connection: scoped.id + ':superseded',
          name: 'Stale endpoint',
        })
        window.__memoryGrantRequests = []
        const fetcher = window.fetch
        window.fetch = (input, init) => {
          const url = new URL(input)
          if (!url.host.endsWith('.example.test') || url.pathname !== '/v1/chat/completions') {
            return fetcher(input, init)
          }
          const { messages } = JSON.parse(init.body)
          window.__memoryGrantRequests.push({
            host: url.host,
            system: messages.filter(({ role }) => role === 'system').map(({ content }) => content).join('\n'),
          })
          return Promise.resolve(new Response(
            'data: {"choices":[{"delta":{"content":"Model reply"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
            { headers: { 'content-type': 'text/event-stream' } }
          ))
        }
        return {
          scoped: { id: scoped.id, name: scoped.name, host: 'scoped.example.test' },
          whole: { id: whole.id, name: whole.name, host: 'connection.example.test' },
        }
      }, ui.locale)
      const disclosure = page.getByRole('button', { name: ui.grants, exact: true })
      const approval = page.getByRole('dialog', { name: ui.permission, exact: true })
      const openDetails = async () => {
        await page.evaluate(() => window.__audit.settingsDialog.openSettings('assistantSettings'))
        await page.getByRole('button', { name: ui.details, exact: true }).click()
      }
      const closeSettings = () => page.evaluate(() => window.__audit.settingsDialog.closeSettings())
      const revokeButton = (provider, scope) =>
        page.getByRole('button', { name: ui.revoke(provider.name, scope), exact: true })
      const expectMemory = async (provider, id, allowed, ask = !allowed) => {
        const count = await page.evaluate(({ provider, id }) => {
          const a = window.__audit
          a.providers.selectModel({ providerId: provider.id, model: 'test-model' })
          a.store.selectSession(id)
          return window.__memoryGrantRequests.length
        }, { provider, id })
        await page.waitForFunction((id) => Boolean(window.__audit.store.useChatStore.getState().sessionCache[id]), id)
        await page.evaluate((id) => {
          const a = window.__audit
          a.drafts.setDraftText(id, 'Which headings should the sample project review use?')
          if (!a.store.sendMessage(id)) throw new Error('Fixture question did not send')
        }, id)
        if (ask) {
          await approval.waitFor()
          assert.equal(await page.evaluate(() => window.__memoryGrantRequests.length), count)
          await approval.getByRole('button', { name: ui.skip, exact: true }).click()
        }
        await page.evaluate(() => window.__audit.waitIdle())
        const requests = await page.evaluate(() => window.__memoryGrantRequests)
        assert.equal(requests.length, count + 1)
        assert.equal(requests.at(-1).host, provider.host)
        assert.equal(requests.at(-1).system.includes('Use the sample project review headings.'), allowed)
      }

      await expectMemory(scoped, 'scoped-a', true)
      await expectMemory(whole, 'scoped-a', true)
      await openDetails()
      assert.equal(await disclosure.getAttribute('aria-expanded'), 'false')
      await disclosure.click()
      const chatAccess = revokeButton(scoped, ui.chatScope('Review A'))
      await chatAccess.waitFor()
      assert.equal(await page.getByText('Stale endpoint', { exact: true }).count(), 0)
      if (process.env.FREESEEK_ASSISTANT_GRANT_PREVIEW && ui.locale === 'zh-CN') {
        await page.screenshot({
          path: process.env.FREESEEK_ASSISTANT_GRANT_PREVIEW,
          animations: 'disabled',
        })
      }
      await chatAccess.click()
      await chatAccess.waitFor({ state: 'detached' })
      await revokeButton(scoped, ui.chatScope('Review B')).waitFor()
      await revokeButton(whole, ui.allScope).waitFor()
      await closeSettings()
      await expectMemory(scoped, 'scoped-a', false)
      await expectMemory(scoped, 'scoped-b', true)
      await expectMemory(whole, 'scoped-a', true)

      await openDetails()
      await disclosure.click()
      const connectionAccess = revokeButton(whole, ui.allScope)
      await connectionAccess.click()
      await connectionAccess.waitFor({ state: 'detached' })
      await revokeButton(scoped, ui.chatScope('Review B')).waitFor()
      await closeSettings()
      await expectMemory(whole, 'scoped-a', false)
      await expectMemory(whole, 'scoped-b', false)
      await expectMemory(scoped, 'scoped-b', true)

      await page.evaluate(() => window.__audit.settingsDialog.openSettings('assistantSettings'))
      await page.getByRole('switch', { name: ui.auto, exact: true }).click()
      await page.waitForFunction(() => window.__audit.assistantLibrary.usesAutomaticMemory(
        window.__audit.assistantLibrary.useAssistantLibrary.getState().data
      ))
      await page.getByRole('button', { name: ui.details, exact: true }).click()
      assert.equal(await disclosure.count(), 0)
      const title = ui.locale === 'zh-CN' ? '第三方连接使用记忆' : 'Memory on third-party connections'
      await page.getByText(title, { exact: true }).click()
      for (const provider of [scoped, whole]) {
        const toggle = page.getByRole('switch', { name: new RegExp(provider.name) })
        assert.equal(await toggle.getAttribute('aria-checked'), 'false')
      }
      await closeSettings()
      // Switching to automatic mode cannot revive revoked grants or expand one chat's scope.
      await expectMemory(scoped, 'scoped-a', false, false)
      await expectMemory(scoped, 'scoped-b', false, false)
      await expectMemory(whole, 'scoped-a', false, false)
      await openDetails()
      await page.getByText(title, { exact: true }).click()
      await page.getByRole('switch', { name: new RegExp(scoped.name) }).click()
      await page.waitForFunction(() => window.__audit.assistantLibrary.useAssistantLibrary.getState().data.automaticAllowedConnections?.length === 1)
      await closeSettings()
      await expectMemory(scoped, 'scoped-a', true)
      await expectMemory(whole, 'scoped-a', false, false)
    })
  }

  await run(
    'assistant memory backup excludes grants and a revoked note comes out of Chinese retrieval',
    async (page) => {
      const result = await page.evaluate(async () => {
        const { assistantLibrary: library, assistantMemory: memory, client } = window.__audit
        const note = await library.saveMemory({
          text: '项目清单的清洁验收使用甲号规范。',
          pinned: false,
        })
        await library.setMemoryEnabled(true)
        await library.allowMemory({ connection: 'deepseek:' + client.API_ORIGIN, name: 'DeepSeek' })
        const before = await library.readAssistantLibrary()
        const backup = await library.exportAssistantLibrary()
        const data = JSON.parse(await backup.text())
        const roundtrip = await library.readAssistantBackup(new File([backup], 'memories.json'))
        const recall = memory.selectMemories(before.memories, '如何验收项目清单？', undefined, 800)
        await library.removeMemory(note)
        await library.revokeMemory('deepseek:' + client.API_ORIGIN)
        const after = await library.readAssistantLibrary()
        await library.importAssistantBackup(roundtrip, false)
        const restored = await library.readAssistantLibrary()
        return {
          before: recall.length,
          after: memory.selectMemories(after.memories, '如何验收项目清单？', undefined, 800).length,
          grantFields: Object.keys(data),
          restored: restored.memories.length,
          grants: restored.grants.length,
          unrelated: memory.selectMemories(restored.memories, '今天吃什么？', undefined, 800)
            .length,
        }
      })
      assert.deepEqual(result, {
        before: 1,
        after: 0,
        grantFields: ['format', 'version', 'memories', 'agents'],
        // A pre-deletion backup cannot silently resurrect a forgotten memory.
        restored: 0,
        grants: 0,
        unrelated: 0,
      })
    }
  )

  await run(
    'memory recalls mixed-case technical decisions, handles multi-decision queries and blocks cloud API tokens',
    async (page) => {
      const result = await page.evaluate(async () => {
        const a = window.__audit,
          l = a.assistantLibrary
        // Exercise recognizable formats without checking in realistic credentials or personal data.
        const fill = (prefix, size) => prefix + 'X'.repeat(size)
        const credSamples = [
          fill('AIza', 35),
          fill('AKIA', 16),
          [fill('eyJ', 14), fill('eyJ', 14), fill('', 14)].join('.'),
          fill('xoxb-', 32),
          fill('hf_', 34),
          '9'.repeat(6) + '20000101' + '000X',
          '138' + '0'.repeat(8),
        ]
        const allBlocked = credSamples.every((sample) => l.containsCredential(sample))

        await a.seed([
          a.fixtures.session({ id: 'dec-1' }),
          a.fixtures.session({ id: 'dec-2' }),
          a.fixtures.session({ id: 'dec-ask' }),
        ])
        a.settings.setApiKey('fixture-decision-case')
        a.settings.setSearch(false)
        await l.setAutomaticMemory(true)
        const systems = []
        window.fetch = async (_, request) => {
          systems.push(JSON.parse(request.body).system ?? '')
          return a.response('收到')
        }
        for (const [id, text] of [
          ['dec-1', '我们最终决定用 PostgreSQL 和 TypeScript 来写导出服务'],
          ['dec-2', '我决定缓存方案采用 Redis 集群'],
          ['dec-ask', '之前我们选的 PostgreSQL 方案是什么？'],
          ['dec-ask', '之前我们定的方案是什么？'],
        ]) {
          a.drafts.setDraftText(id, text)
          a.store.sendMessage(id)
          await a.waitIdle()
        }
        return {
          allBlocked,
          recalledPostgres: String(systems[2]).includes('PostgreSQL'),
          recalledWhenMultiWithoutLastTime:
            String(systems[3]).includes('Redis') || String(systems[3]).includes('PostgreSQL'),
        }
      })
      assert.deepEqual(result, {
        allBlocked: true,
        recalledPostgres: true,
        recalledWhenMultiWithoutLastTime: true,
      })
    }
  )
}
