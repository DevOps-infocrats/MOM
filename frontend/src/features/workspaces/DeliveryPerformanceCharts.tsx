import { useMemo, useState } from 'react'
import { BarChart3, ChartScatter, LineChart } from 'lucide-react'
import { chartData, mean, percentLabel, ratingBand, ratingLabel, TARGET, type ChartCommitment, type ChartPerson, type ChartTask, type Period } from './deliveryChartData'
import './DeliveryPerformanceCharts.css'

type View = 'scatter'|'bars'|'trend'
type Employee = ReturnType<typeof chartData>['employees'][number]
type Bucket = ReturnType<typeof chartData>['buckets'][number]
const dateName = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',timeZone:'UTC'})
const steps=[0,25,50,75,100]
const scale={left:60,right:700,top:22,bottom:258}
const x=(value:number)=>scale.left+(scale.right-scale.left)*value/100
const y=(value:number)=>scale.bottom-(scale.bottom-scale.top)*value/100
const range=[0,20,40,60,80,100]
const bands=['80-100','60 to under 80','Below 60','Not scored']
const bandKeys=['high','medium','low','unrated']

export default function DeliveryPerformanceCharts({people,tasks,commitments,asOf,onOpen}: {
  people:ChartPerson[];tasks:ChartTask[];commitments:ChartCommitment[];asOf?:string;onOpen:(id:string)=>void
}) {
  const [view,setView] = useState<View|null>(null)
  const [period,setPeriod] = useState<Period>('week')
  const cutoff = asOf ? Date.parse(asOf) : Date.now()
  const data = useMemo(()=>chartData(people,tasks,commitments,cutoff,period),[people,tasks,commitments,cutoff,period])
  const likelyView = data.employees.some(p=>p.completion!==null&&p.rating!==null)?'scatter':'bars'
  // Filtering never changes a chart the user explicitly selected.
  const effective = view ?? likelyView
  return <section className="performance-charts" aria-label="Performance charts">
    <header className="performance-chart-top">
      <div><b>Performance charts</b><small>Last 90 days</small></div>
      <div className="delivery-toggle" role="group" aria-label="Chart type">
        <button type="button" aria-pressed={effective==='scatter'} onClick={()=>setView('scatter')}><ChartScatter size={16}/> Scatter</button>
        <button type="button" aria-pressed={effective==='bars'} onClick={()=>setView('bars')}><BarChart3 size={16}/> Target bars</button>
        <button type="button" aria-pressed={effective==='trend'} onClick={()=>setView('trend')}><LineChart size={16}/> Trend</button>
      </div>
    </header>
    <div className="performance-chart-body">
      {effective==='scatter'?<Scatter rows={data.employees} open={onOpen} onBars={()=>setView('bars')}/>:
        effective==='bars'?<TargetBars rows={data.employees} open={onOpen}/>:
        <Trend rows={data.buckets} period={period} setPeriod={setPeriod}/>}
    </div>
    <p className="performance-chart-note">Completion counts visible tasks assigned to the selected people, grouped by due date (or creation date if undated). Future-due tasks are excluded. Delivery scores measure timeliness on a 0-100 scale, not work quality.</p>
  </section>
}

function Scatter({rows,open,onBars}:{rows:Employee[];open:(id:string)=>void;onBars:()=>void}) {
  const valid = rows.filter((row):row is Employee & {completion:number;rating:number}=>row.completion!==null&&row.rating!==null)
  const xc=mean(valid.map(p=>p.completion)), yc=mean(valid.map(p=>p.rating))
  const [picked,setPicked]=useState<string|null>(null)
  const groups = new Map<string,typeof valid>()
  for(const row of valid) {
    const key=row.completion+'|'+row.rating
    groups.set(key,[...(groups.get(key)??[]),row])
  }
  const selected=groups.get(picked??'')
  return <section aria-label="Scatter: delivery score versus task completion">
    <h3>Delivery rating vs. task completion</h3>
    <p>Dashed lines mark the averages for employees shown. Select a dot or a name to inspect the underlying tasks.</p>
    {!valid.length ? <div className="performance-chart-empty">
      <strong>No employees have both metrics in this view.</strong>
      <span>A delivery score appears after five scored commitments. Completion is still available for employees with eligible tasks.</span>
      <button type="button" onClick={onBars}>View target bars</button>
    </div> : <>
      <div className="performance-svg-scroller"><svg className="performance-svg" viewBox="0 0 730 320" role="group" aria-label="Employee scatter plot">
        <rect className="performance-chart-grid-bg" x={scale.left} y={scale.top} width={scale.right-scale.left} height={scale.bottom-scale.top}/>
        {steps.map(t=><g key={t}><line className="performance-grid-line" x1={x(t)} x2={x(t)} y1={scale.top} y2={scale.bottom}/><text x={x(t)} y={281} textAnchor="middle">{t}%</text></g>)}
        {range.map(t=><g key={t}><line className="performance-grid-line" x1={scale.left} x2={scale.right} y1={y(t)} y2={y(t)}/><text x={44} y={y(t)+4} textAnchor="end">{t}</text></g>)}
        <line className="performance-average" x1={x(xc!)} x2={x(xc!)} y1={scale.top} y2={scale.bottom}/>
        <line className="performance-average" x1={scale.left} x2={scale.right} y1={y(yc!)} y2={y(yc!)}/>
        <text x={380} y={309} textAnchor="middle">Task completion (%)</text>
        <text x={13} y={144} transform="rotate(-90 13 144)" textAnchor="middle">Delivery score (0-100)</text>
        {[...groups.entries()].map(([key,group])=>{
          const first=group[0], name=group.length>1?group.length+' employees at '+percentLabel(first.completion)+', '+ratingLabel(first.rating):first.name+': '+percentLabel(first.completion)+', '+ratingLabel(first.rating)
          const activate=()=>group.length===1?open(first.id):setPicked(key)
          return <g key={key} className={'performance-dot '+ratingBand(first.rating)} role="button" tabIndex={0} aria-label={name} onClick={activate}
            onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();activate()}}}>
            <title>{group.map(p=>p.name).join(', ')}: {percentLabel(first.completion)}, {ratingLabel(first.rating)}</title>
            <circle cx={x(first.completion)} cy={y(first.rating)} r={group.length>1?11:7}/>
            {group.length>1&&<text className="performance-dot-count" x={x(first.completion)} y={y(first.rating)+4} textAnchor="middle">{group.length}</text>}
          </g>
        })}
      </svg></div>
      <p className="performance-average-label">Average: {percentLabel(xc)} completion · {ratingLabel(yc)} delivery score</p>
      <ul className="performance-scatter-list" aria-label={selected?'Employees at this point':'Employees plotted'}>
        {(selected??valid).map(row=><li key={row.id}><button type="button" onClick={()=>open(row.id)}>{row.name}<span>{percentLabel(row.completion)} · {ratingLabel(row.rating)}</span></button></li>)}
      </ul>
      {selected&&<button type="button" onClick={()=>setPicked(null)}>Show all plotted employees</button>}
      {valid.length!==rows.length&&<p>{rows.length-valid.length} without both metrics aren’t plotted.</p>}
    </>}
  </section>
}

function TargetBars({rows,open}:{rows:Employee[];open:(id:string)=>void}) {
  return <section aria-label="Target bars: task completion by employee">
    <h3>Task completion by employee</h3>
    <p>Sorted by completion rate. The dashed marker shows the {TARGET}% target; color shows the delivery score band.</p>
    <ul className="performance-legend" aria-label="Delivery score bands">{bands.map((label,index)=><li key={label}><i className={bandKeys[index]}/>{label}</li>)}</ul>
    <div className="performance-bullets">
      <div className="performance-bullet-head"><span>Employee</span><span className="performance-axis" aria-hidden="true">{steps.map(t=><span key={t}>{t}%</span>)}</span><span>Completion / score</span></div>
      <ul>{rows.map(row=><li key={row.id}>
        <button className="performance-bullet-row" type="button" onClick={()=>open(row.id)}>
          <span><b>{row.name}</b><small>{row.total?row.done+' of '+row.total+' completed':'No eligible tasks'}</small></span>
          <span className={'performance-track'+(row.completion===null?' missing':'')} aria-hidden="true">
            {row.completion!==null&&<span className={'performance-fill '+ratingBand(row.rating)} style={{width:row.completion+'%'}}/>}
            <i className="performance-target" style={{left:TARGET+'%'}}/>
          </span>
          <span><b>{row.completion===null?'—':percentLabel(row.completion)}</b><small>{ratingLabel(row.rating)}</small></span>
        </button>
      </li>)}</ul>
    </div>
  </section>
}

function Trend({rows,period,setPeriod}:{rows:Bucket[];period:Period;setPeriod:(value:Period)=>void}) {
  const [active,setActive]=useState<number|null>(null)
  const current=active!==null?rows[active]:null
  const hasRates=rows.some(b=>b.completion!==null)
  const hasRatings=rows.some(b=>b.rating!==null)
  return <section aria-label="Trend: completion and delivery score over time">
    <header className="performance-trend-head"><div><h3>Performance over time</h3><p>Completion is measured at the end of each period. Periods use UTC. Gaps mean there wasn’t enough data.</p></div>
      <label>Group by <select aria-label="Trend period" value={period} onChange={event=>{setActive(null);setPeriod(event.target.value as Period)}}><option value="week">Weekly</option><option value="month">Monthly</option></select></label>
    </header>
    <TrendPanel title="Task completion" records={rows} values={rows.map(row=>row.completion)} active={active} select={setActive} target={TARGET}/>
    <TrendPanel title="Average delivery score" records={rows} values={rows.map(row=>row.rating)} active={active} select={setActive} rating/>
    {!hasRates&&<p>No eligible tasks in the selected periods.</p>}
    {!hasRatings&&<p>No periods have five scored commitments yet.</p>}
    {current&&<p className="performance-period-readout" role="status"><strong>From {dateName.format(new Date(current.date))}:</strong> {percentLabel(current.completion)} ({current.done} of {current.total}) · {ratingLabel(current.rating)} ({current.scored} scored)</p>}
    <details className="performance-trend-table"><summary>View trend data</summary><div className="delivery-table-wrap"><table><thead><tr><th>Period from</th><th>Completed / eligible</th><th>Completion</th><th>Delivery rating</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.date}><th scope="row">{dateName.format(new Date(row.date))}</th><td>{row.done} / {row.total}</td><td>{percentLabel(row.completion)}</td><td>{ratingLabel(row.rating)}</td></tr>)}</tbody></table></div></details>
  </section>
}

function TrendPanel({title,records,values,active,select,rating=false,target}: {
  title:string;records:Bucket[];values:(number|null)[];active:number|null;select:(index:number)=>void;rating?:boolean;target?:number
}) {
  const left=52,right=686,top=18,bottom=150
  const at=(index:number)=>records.length<2?(left+right)/2:left+(right-left)*index/(records.length-1)
  const height=(value:number)=>bottom-(bottom-top)*value/100
  const path=values.map((value,index)=>value===null?'':(index===0||values[index-1]===null?'M':'L')+at(index)+' '+height(value)).join(' ')
  const tickSet=rating?[0,20,40,60,80,100]:steps
  return <div className={'performance-trend-panel '+(rating?'is-rating':'')}>
    <h4>{title}</h4><div className="performance-svg-scroller"><svg className="performance-svg" viewBox="0 0 730 184" role="group" aria-label={title+' trend'}>
      {tickSet.map(t=><g key={t}><line className="performance-grid-line" x1={left} x2={right} y1={height(t)} y2={height(t)}/>
        <text x={39} y={height(t)+4} textAnchor="end">{rating?t:t+'%'}</text></g>)}
      {target&&<g><line className="performance-average" x1={left} x2={right} y1={height(target)} y2={height(target)}/><text x={right+5} y={height(target)+4}>{target}%</text></g>}
      {active!==null&&records[active]&&<line className="performance-average" x1={at(active)} x2={at(active)} y1={top} y2={bottom}/>}
      <path className="performance-trend-line" d={path}/>
      {records.map((bucket,i)=><g key={bucket.date}>
        {(records.length<=6||i===records.length-1||i%3===0&&i<records.length-2)&&<text x={at(i)} y={176} textAnchor="middle">{dateName.format(new Date(bucket.date))}</text>}
        {values[i]!==null&&<circle className="performance-trend-point" cx={at(i)} cy={height(values[i]!)} r={active===i?6:4.5} tabIndex={0} role="button"
          aria-label={dateName.format(new Date(bucket.date))+': '+(rating?ratingLabel(bucket.rating):percentLabel(bucket.completion))}
          onMouseEnter={()=>select(i)} onFocus={()=>select(i)} onClick={()=>select(i)}
          onKeyDown={event=>{if(event.key===' '||event.key==='Enter'){event.preventDefault();select(i)}}}>
          <title>{dateName.format(new Date(bucket.date))}: {rating?ratingLabel(bucket.rating):percentLabel(bucket.completion)}</title>
        </circle>}
      </g>)}
    </svg></div>
  </div>
}
