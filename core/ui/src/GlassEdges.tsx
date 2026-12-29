import {memo} from 'react';

// Static ambient emerald lighting paired with CSS specular rim borders.
// Zero rAF loops, zero DOM cloning, and zero full-window SVG displacement filters.
export type GlassMode='on'|'off';
// On unless switched off in Preferences (an earlier "follow system" choice counts as on).
export function storedGlassMode():GlassMode{try{return localStorage.getItem('chemez-glass-effects')==='off'?'off':'on';}catch{return 'on';}}
export const GlassEdges=memo(function GlassEdges({mode}:{mode:GlassMode}){
  if(mode==='off')return null;
  return <div className="glass-scene" aria-hidden="true"><span className="glass-light one"/><span className="glass-light two"/><span className="glass-light three"/></div>;
});
