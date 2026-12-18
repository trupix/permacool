'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Pause, Play } from 'lucide-react';
import { modes, paintFlow } from './illustration';

const scenarios = {on:'System on', off:'System off', loss:'Internet out', back:'Reconnected'} as const;
const sections = ['Sample batch', 'Sensor checks', 'Save & retry', 'Events & weather', 'Rollout'];
type Mode = keyof typeof scenarios;

export function FlowGuide({ panels }: { panels: ReactNode[] }) {
  const [mode, setMode] = useState<Mode>('on');
  const [paused, setPaused] = useState(true);
  const [active, setActive] = useState(0);
  const scene = useRef<SVGSVGElement>(null);
  const ticks = useRef<SVGSVGElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const data = modes[mode];

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setPaused(motion.matches);
    sync();
    motion.addEventListener('change', sync);
    return () => motion.removeEventListener('change', sync);
  }, []);

  useEffect(() => {
    const picture = scene.current, timeline = ticks.current;
    if (!picture || !timeline) return;
    let width = 0;
    const resize = () => {
      if (picture.clientWidth === width) return;
      width = picture.clientWidth;
      paintFlow(picture, timeline, mode, paused);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(picture);
    return () => observer.disconnect();
  }, [mode, paused]);

  return <>
    <div className="gd-controls">
      <div className="gd-options" role="group" aria-label="Illustrated scenarios, not equipment controls">
        {(Object.keys(scenarios) as Mode[]).map(key => (
          <button type="button" key={key} aria-pressed={mode === key} onClick={() => setMode(key)}>{scenarios[key]}</button>
        ))}
      </div>
      <button type="button" className="gd-motion" onClick={() => setPaused(!paused)}>
        {paused ? <Play size={14}/> : <Pause size={14}/>} {paused ? 'Play' : 'Pause'} animation
      </button>
    </div>
    <div className="gd-scene">
      <svg ref={scene} id="gd-art" aria-hidden="true"/>
      <div className="gd-bodies">
        <div className="gd-caption"><strong>EPIC · PAC Control</strong><span className="gd-cue">CH1, pump &amp; KE2</span><span className="gd-cue">{data.caps[0]}</span></div>
        <div className="gd-caption"><strong>Node-RED on EPIC</strong><span className="gd-cue">Local SQLite queue</span><span className="gd-cue">{data.caps[1]}</span></div>
        <div className="gd-caption"><strong>PermaCool website</strong><span className="gd-cue">{data.caps[2]}</span><span className="gd-cue">{data.caps[3]}</span></div>
      </div>
    </div>
    <div className="gd-track">
      <div className="gd-pair"><h3>{data.name}</h3><span className="gd-tag">{data.key}</span></div>
      <svg ref={ticks} id="gd-ticks" role="img"/>
      <div className="gd-result" aria-live="polite" aria-atomic="true">
        <svg width="23" height="19" viewBox="0 0 23 19" aria-hidden="true" fill="none" stroke="var(--back)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d={mode === 'loss' ? 'M6 4L17 15M17 4L6 15' : 'M6 5L1 10L6 15M1 10H15Q21 10 21 4'}/>
        </svg>
        <span><b>{data.result}</b> · {data.note}</span>
      </div>
    </div>
    <div className="gd-tabs" ref={tabs} role="tablist" aria-label="Telemetry reference">
      {sections.map((section, i) => <button type="button" key={section} role="tab" id={'gd-tab-'+i}
        aria-controls={'gd-panel-'+i} aria-selected={active === i} tabIndex={active === i ? 0 : -1}
        onClick={() => setActive(i)}
        onKeyDown={e => {
          const next = {Home: 0, End: sections.length-1, ArrowRight: (i+1)%sections.length,
            ArrowLeft: (i+sections.length-1)%sections.length}[e.key];
          if (next === undefined) return;
          e.preventDefault();
          setActive(next);
          tabs.current?.querySelectorAll('button')[next]?.focus();
        }}>{section}</button>)}
    </div>
    {panels.map((panel,i) => <section key={sections[i]} className="gd-tabbody" id={'gd-panel-'+i}
      role="tabpanel" aria-labelledby={'gd-tab-'+i} hidden={active !== i}>{panel}</section>)}
  </>;
}
