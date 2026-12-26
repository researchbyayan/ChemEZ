import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {expect,it} from 'vitest';
import NamingQuiz,{Structure,topicGroup} from './NamingQuiz';

it('matches the topic label saved in Progress, including multiword groups',()=>{
  const groups=[{id:'alkanes',label:'Alkanes',count:16},{id:'acids',label:'Acids and esters',count:21}];
  expect(topicGroup(groups,'IUPAC naming: alkanes')).toBe('alkanes');
  expect(topicGroup(groups,'IUPAC naming: acids and esters')).toBe('acids');
  expect(topicGroup(groups,'IUPAC naming: all groups')).toBe('all');
  expect(topicGroup(groups)).toBe('all');
});

it('keeps vector markup inside an image and shows the formula',()=>{
  const svg='<svg><path stroke="#fff"/></svg>';
  const html=renderToStaticMarkup(createElement(Structure,{svg,formula:'C₄H₁₀'}));
  expect(html).toContain('alt="Structure of the compound to name"');
  expect(html).toContain('data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg));
  expect(html).not.toContain('<svg');
  expect(html).toContain('C₄H₁₀');
});

it('starts with a loading status and can stay hidden',()=>{
  expect(renderToStaticMarkup(createElement(NamingQuiz,{active:true}))).toContain('Loading groups');
  expect(renderToStaticMarkup(createElement(NamingQuiz,{active:false}))).toContain('hidden=""');
});

it('uses a consistent drawing scale for questions and a smaller one for review',()=>{
  const props={svg:'<svg width="120px" height="80px"></svg>',formula:'C₃H₈'};
  expect(renderToStaticMarkup(createElement(Structure,props))).toContain('width:240px');
  expect(renderToStaticMarkup(createElement(Structure,{...props,scale:0.9}))).toContain('width:108px');
});
