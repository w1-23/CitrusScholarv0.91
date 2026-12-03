import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupContext, layoutContext, requestBuckets, usedFraction } from '../src/lib/context-layout.ts';

const rows = Array.from({length:155},(_,i) => ({id:`t${i+1}`,round:i+1,tokens:500,kind:'result',label:'result',tool:'read'}));
const sum = values => values.reduce((n,item)=>n+item.tokens,0);

test('bounded visual area does not affect numbers and reserves independent free space', () => {
 const share=usedFraction(154_000,500_000,1200);
 assert.notEqual(share,154_000/500_000);
 assert.ok(share>.3 && share<.4);
 assert.ok(usedFraction(499_999,500_000,420)<.98);
 assert.equal(usedFraction(501_000,500_000,420),1);
 assert.equal(usedFraction(0,500_000,420),0);
});

test('recent calls with same names remain separate, history aggregates and density is adaptive', () => {
 const groups=groupContext(rows,850,420);
 assert.equal(sum(groups),sum(rows));
 assert.ok(groups.some(row=>row.mode==='older'));
 assert.ok(groups.some(row=>row.mode==='middle'));
 assert.ok(groups.filter(row=>row.tool==='read' && row.mode==='item').length>5);
 assert.ok(groups.every(row=>row.weight<=row.tokens*1.25));
 assert.ok(groupContext(rows,210,180).filter(row=>row.mode==='item').length<groups.filter(row=>row.mode==='item').length);
 assert.deepEqual(groupContext(rows,850,420),groups);
});

test('recursive treemap fills its own bounds and retains all source members', () => {
 const input=[...rows,{id:'system',tokens:8020,kind:'system',label:'prompt'},{id:'tiny',tokens:1,kind:'conversation',label:'user',round:1}];
 const groups=groupContext(input,850,420);
 assert.deepEqual(groups.flatMap(item=>item.items.map(entry=>entry.id)).sort(),input.map(e=>e.id).sort());
 const cells=layoutContext(groups,850,420);
 assert.equal(sum(cells),sum(input));
 assert.ok(Math.abs(cells.reduce((n,item)=>n+item.width*item.height,0)-850*420)<1e-7);
 assert.ok(cells.every(row=>row.x>=0 && row.y>=0 && row.x+row.width<=850.001 && row.y+row.height<=420.001));
 assert.deepEqual(layoutContext([],0,1),[]);
});

test('trend buckets adjacent original requests without losing or reordering them', () => {
 const values=Array.from({length:111},(_,i)=>i+1);
 const bins=requestBuckets(values,87);
 assert.ok(bins.length<=Math.floor(87/8));
 assert.deepEqual(bins.flat(),values);
 assert.deepEqual(requestBuckets([1,2,3],100),[[1],[2],[3]]);
});
