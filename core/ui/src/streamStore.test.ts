import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createStreamStore} from './streamStore';

describe('streamStore',()=>{
  beforeEach(()=>{vi.useFakeTimers();});
  afterEach(()=>{vi.useRealTimers();});

  it('commits token #1 immediately at 0 ms and batches subsequent visible deltas at 33 ms',()=>{
    const store=createStreamStore({isHidden:()=>false});
    const notifications:string[]=[];
    store.subscribe(()=>notifications.push(store.getSnapshot()));

    store.pushDelta('Ethanol');
    expect(store.getSnapshot()).toBe('Ethanol');
    expect(notifications).toEqual(['Ethanol']);

    store.pushDelta(' is');
    store.pushDelta(' polar');
    expect(store.getSnapshot()).toBe('Ethanol');
    expect(store.getPendingText()).toBe('Ethanol is polar');

    vi.advanceTimersByTime(32);
    expect(store.getSnapshot()).toBe('Ethanol');

    vi.advanceTimersByTime(1);
    expect(store.getSnapshot()).toBe('Ethanol is polar');
    expect(notifications).toEqual(['Ethanol','Ethanol is polar']);
  });

  it('slows batching to 100 ms when offscreen and 200 ms when hidden',()=>{
    let hidden=false;
    const store=createStreamStore({isHidden:()=>hidden});
    store.pushDelta('Start');
    expect(store.getSnapshot()).toBe('Start');

    store.setOffscreen(true);
    store.pushDelta(' offscreen');
    vi.advanceTimersByTime(99);
    expect(store.getSnapshot()).toBe('Start');
    vi.advanceTimersByTime(1);
    expect(store.getSnapshot()).toBe('Start offscreen');

    hidden=true;
    store.pushDelta(' hidden');
    vi.advanceTimersByTime(199);
    expect(store.getSnapshot()).toBe('Start offscreen');
    vi.advanceTimersByTime(1);
    expect(store.getSnapshot()).toBe('Start offscreen hidden');
  });

  it('flushes immediately on commit() and resets cleanly on clear()',()=>{
    const store=createStreamStore({isHidden:()=>false});
    const listener=vi.fn();
    const unsub=store.subscribe(listener);

    store.pushDelta('H2O');
    store.pushDelta(' has bent geometry.');
    expect(store.getSnapshot()).toBe('H2O');

    store.commit();
    expect(store.getSnapshot()).toBe('H2O has bent geometry.');
    expect(listener).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(200);
    expect(listener).toHaveBeenCalledTimes(2);

    store.clear();
    expect(store.getSnapshot()).toBe('');
    expect(store.getPendingText()).toBe('');
    expect(listener).toHaveBeenCalledTimes(3);

    // After clear(), the next first token commits synchronously at 0 ms again.
    store.pushDelta('Next');
    expect(store.getSnapshot()).toBe('Next');
    expect(listener).toHaveBeenCalledTimes(4);

    unsub();
    store.pushDelta(' ignored');
    store.commit();
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it('supports setText() snapshots with 0 ms first paint and batched updates',()=>{
    const store=createStreamStore({isHidden:()=>false});
    store.setText('First');
    expect(store.getSnapshot()).toBe('First');

    store.setText('First draft updated');
    expect(store.getSnapshot()).toBe('First');
    vi.advanceTimersByTime(33);
    expect(store.getSnapshot()).toBe('First draft updated');

    store.setText('');
    expect(store.getSnapshot()).toBe('');
  });
});
