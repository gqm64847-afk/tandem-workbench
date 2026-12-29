// Deliberately offline stdio fixture, launched only with a test-supplied command.
import { createInterface } from 'node:readline'
const variant = process.argv[2]
const emit = (obj) => console.log(JSON.stringify({ jsonrpc: '2.0', ...obj }))
const update = (sessionId, sessionUpdate, text) =>
  emit({
    method: 'session/update',
    params: { sessionId, update: { sessionUpdate, content: { type: 'text', text } } },
  })
const sessionId = 'fixture-ABC'
let prompt,
  route = '',
  model = ''
for await (const row of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(row)
  const answer = (result) => emit({ id, result })
  if (method === 'initialize') {
    answer({
      protocolVersion: variant === 'wrong-version' ? 2 : 1,
      agentCapabilities: {
        loadSession: variant !== 'new-only',
        sessionCapabilities: ['resume', 'unsupported', 'expired', 'auth', 'quota'].includes(variant)
          ? { resume: {} }
          : {},
      },
    })
  } else if (['session/new', 'session/load', 'session/resume'].includes(method)) {
    route = method
    if (route !== 'session/new' && params.sessionId !== sessionId) process.exit(5)
    if (route === 'session/load' && ['invalid-session', 'internal'].includes(variant)) {
      const data =
        variant === 'invalid-session'
          ? { details: 'Invalid session identifier PRIVATE. Searched for sessions in PRIVATE' }
          : { service: 'session' }
      emit({ id, error: { code: -32603, message: 'Internal error', data } })
      continue
    }
    if (route === 'session/resume') {
      const failure = {
        unsupported: [-32601, 'Method not found'],
        auth: [-32000, 'private-account@example.test'],
        expired: [-32002, 'Session not found PRIVATE'],
        quota: [-32000, 'Rate limit exceeded PRIVATE'],
      }[variant]
      if (failure) {
        emit({ id, error: { code: failure[0], message: failure[1] } })
        continue
      }
    }
    update(sessionId, 'agent_message_chunk', '历史记录不能重复回传')
    const catalog =
      variant === 'legacy'
        ? {
            models: {
              currentModelId: 'alpha',
              availableModels: [
                { modelId: 'alpha', name: 'A' },
                { modelId: 'beta', name: 'B' },
              ],
            },
          }
        : {
            configOptions: [
              {
                id: 'active-model',
                category: 'model',
                currentValue: 'alpha',
                options: [
                  {
                    name: 'Mock API',
                    options: [
                      { value: 'alpha', name: 'A' },
                      { value: 'beta', name: 'B' },
                    ],
                  },
                ],
              },
            ],
          }
    answer({ sessionId: variant === 'wrong-session' ? 'other' : sessionId, ...catalog })
  } else if (method === 'session/set_config_option' || method === 'session/set_model') {
    if (method === 'session/set_config_option' && params.configId !== 'active-model') process.exit(6)
    model = method + ' ' + (params.value ?? params.modelId)
    answer({})
  } else if (method === 'session/prompt') {
    if (params.sessionId !== sessionId || params.prompt[0].text !== 'synthetic input') process.exit(7)
    prompt = id
    update('somebody-else', 'agent_message_chunk', '其它会话内容')
    update(sessionId, 'agent_thought_chunk', '私有内部内容')
    update(sessionId, 'agent_message_chunk', route + ' ' + model)
    emit({
      id: 9001,
      method: 'session/request_permission',
      params: { sessionId, options: [{ optionId: 'allow', kind: 'allow_always' }] },
    })
  } else if (id === 9001) {
    if (result.outcome.outcome !== 'cancelled') process.exit(8)
    update(sessionId, 'agent_message_chunk', ' 保持权限')
    if (variant !== 'cancel')
      emit({ id: prompt, result: { stopReason: variant === 'incomplete' ? 'max_tokens' : 'end_turn' } })
  } else if (method === 'session/cancel') break
}
