import test from 'node:test';
import assert from 'node:assert/strict';
import {branchTitle} from '../src/branch-title.ts';
test('recursively forking and old action suffixes produce one stable short branch label',()=>{
 const a=branchTitle('Library · Regenerated · Regenerated','018f0000-0000-7000-8000-000000a3f82c');
 assert.equal(a,'Library · #A3F82C');
 assert.equal(branchTitle(a,'018f0000-0000-7000-8000-00000098f012'),'Library · #98F012');
 assert.equal(branchTitle('An edited story','018f0000-0000-7000-8000-00000098f012'),'An edited story · #98F012');
});
test('titles obey the UTF-8 byte bound without splitting a code point',()=>{
 const value=branchTitle('🌍'.repeat(120),'018f0000-0000-7000-8000-00000098f012');
 assert.ok(new TextEncoder().encode(value).length<=256);
 assert.ok(value.endsWith(' · #98F012'));assert.ok(!value.includes('\uFFFD'));
});
