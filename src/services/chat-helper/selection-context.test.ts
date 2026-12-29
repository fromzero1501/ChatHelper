// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import test from 'node:test'
import { confirmSelection, refreshSelection, type ReadyPreview } from './selection-context.ts'
import { selectHistory } from './history.ts'
import { draftWithHistory } from './context-draft.ts'

const scope = { sessionId: 'local-a', meId: 'owner', otherId: 'buyer' }
function create(content = '想确认一下价格'): ReadyPreview {
  const selection = selectHistory({ ...scope, messages: [
    { sessionId: scope.sessionId, senderId: 'buyer', messageId: 11, speaker: '同名', timestamp: 4, content },
    { sessionId: scope.sessionId, senderId: 'owner', messageId: 12, speaker: '同名', timestamp: 5, content: '不选' },
  ] })
  return { status: 'ready', ...scope, selection }
}

test('omits unapproved messages and rejects stale or repeated identifiers', () => {
  const preview = create()
  assert.throws(() => confirmSelection(preview, [11, 11], false))
  assert.throws(() => confirmSelection(preview, [33], false))
  const approved = confirmSelection(preview, [11], false)
  assert.throws(() => refreshSelection(approved, create('被更正的发言')))
  assert.throws(() => refreshSelection(approved, { ...preview, otherId: 'other' }))
  const request = draftWithHistory({ incoming: '能少吗', goal: '', mode: 'auto' }, new AbortController().signal,
    refreshSelection(approved, create()))
  assert.deepEqual(JSON.parse(request.user).history, [{ role: 'other', content: '想确认一下价格' }])
  assert.doesNotMatch(request.user, /不选|同名|local-a|buyer|owner/)
})
