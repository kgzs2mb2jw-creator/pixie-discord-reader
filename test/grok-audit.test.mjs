import test from 'node:test'; import assert from 'node:assert/strict';
import { guardRoute } from '../src/discord.mjs';
const G='1483585682621337825', C='1483585685888962625', SELF='1561958581408899144';
const deny = (r,q,s) => assert.throws(() => guardRoute(r,G,new Set([C]),q,s), e => e.code==='ROUTE_DENIED');
test('member route only for own bot id', () => { guardRoute(`/guilds/${G}/members/${SELF}`,G,new Set(),{},SELF); deny(`/guilds/${G}/members/123`,{},SELF); deny(`/guilds/${G}/members/${SELF}`,{},undefined); });
test('traversal/encoded/other-guild routes refused', () => {
  for (const r of [`/channels/${C}/../guilds/1/members`, `/channels/${C}/messages/1/reactions`, `/channels/${C}%2fmessages`, `/guilds/1/channels`, `/channels/999/messages`, `/channels/${C}/messages?x=1`, `/guilds/${G}/members`, `/users/@me/channels`]) deny(r);
});
