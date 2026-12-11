import { describe, expect, it } from 'vitest'
import { chartData, ratingBand } from './deliveryChartData'

const clock=Date.parse('2026-12-10T17:00:00Z')
const people=[{id:'r',name:'Rated',score:80,scored:5},{id:'u',name:'Unrated',score:null,scored:0}]
const assignment=(id:string)=>({id,roles:['Assignee']})

describe('Performance chart data',()=>{
  it('uses dated assignee cohorts and leaves missing ratings and denominators blank',()=>{
    const input=[
      {id:'a',created_at:'2026-11-01T00:00:00Z',due_at:'2026-12-08T00:00:00Z',completed_at:'2026-12-07T00:00:00Z',people:[assignment('r'),assignment('r'),{id:'u',roles:['Reviewer']}]},
      {id:'b',created_at:'2026-12-06T00:00:00Z',due_at:null,completed_at:null,people:[assignment('r')]},
      {id:'c',due_at:'2026-12-11T00:00:00Z',completed_at:null,people:[assignment('u')]},
      {id:'d',due_at:'2025-12-05T00:00:00Z',completed_at:null,people:[assignment('u')]},
    ]
    expect(chartData(people,input,[],clock,'week').employees.map(({completion,rating,done,total})=>[completion,rating,done,total])).toEqual([
      [50,80,1,2],[null,null,0,0],
    ])
    expect([ratingBand(80),ratingBand(60),ratingBand(0),ratingBand(null)]).toEqual(['high','medium','low','unrated'])
  })
  it('counts early and recently finished older work, but not unfinished future work',()=>{
    const assigned=[assignment('r')]
    const completed_at='2026-12-10T16:00:00Z'
    const future='2026-12-18T00:00:00Z'
    const input=[
      {id:'early',due_at:future,completed_at,people:assigned},
      {id:'old',due_at:'2026-08-01T00:00:00Z',completed_at,people:assigned},
      {id:'undated',created_at:'2026-08-01T00:00:00Z',due_at:null,completed_at,people:assigned},
      {id:'unfinished',due_at:future,completed_at:null,people:assigned},
      {id:'futureCompletion',due_at:future,completed_at:future,people:assigned},
    ]
    const chart=chartData(people,input,[],clock,'week')
    expect(chart.employees[0]).toMatchObject({done:3,total:3,completion:100,rating:80})
    expect(chart.buckets.at(-1)).toMatchObject({done:3,total:3,completion:100})
    expect(chart.buckets.slice(0,-1).every(bucket=>bucket.total===0)).toBe(true)
  })

  it('counts a shared task once in a trend and never uses later completions to improve an earlier period',()=>{
    const tasks=[{id:'shared',due_at:'2026-12-03T12:00:00Z',completed_at:'2026-12-08T12:00:00Z',people:people.map(p=>assignment(p.id))}]
    const scores=[...Array.from({length:5},()=>({member_id:'r',score:80,handoff_at:'2026-12-04T12:00:00Z'})),
      {member_id:'u',score:100,handoff_at:'2026-12-09T12:00:00Z'}]
    const weekly=chartData(people,tasks,scores,clock,'week').buckets
    expect(weekly.at(-2)).toMatchObject({done:0,total:1,completion:0,rating:80,scored:5})
    expect(weekly.at(-1)).toMatchObject({done:0,total:0,completion:null,rating:null,scored:1})
    expect(chartData(people,tasks,scores,clock,'month').buckets.at(-1)).toMatchObject({done:1,total:1,completion:100,scored:6})
    expect(chartData([people[1]],tasks,scores,clock,'week').buckets.at(-2)?.rating).toBeNull()
  })
})
