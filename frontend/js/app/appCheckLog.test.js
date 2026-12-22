import {afterEach,expect,it,vi} from "vitest";
import {recordAppCheck,pendingIssues,clearSentIssues} from "../../public/app-check-log.js";

afterEach(()=>vi.unstubAllGlobals());

it("queues only coarse App Check diagnostics, expires old rows and retains new errors on ack",()=>{
  let data;
  vi.stubGlobal("localStorage",{getItem:()=>data,setItem:(_,value)=>{data=value;},removeItem:()=>{data=null;}});
  vi.stubGlobal("location",{pathname:"/bank/admin.html"});
  const now=Date.now(),minute=Math.floor(now/60000);
  const error={code:"appCheck/initial-throttle",customData:{httpStatus:403},message:"private"};
  recordAppCheck({code:"auth/internal-error"},now);
  recordAppCheck(error,now);
  recordAppCheck(error,now);
  const sent=pendingIssues(now);
  expect(sent).toEqual([{minute,area:"admin",reason:"denied"}]);
  expect(data).not.toContain("private");
  recordAppCheck({code:"appCheck/throttled"},now);
  clearSentIssues(sent);
  expect(pendingIssues(now)).toEqual([{minute,area:"admin",reason:"throttled"}]);
  for(let i=1;i<=25;i++) recordAppCheck(error,now+i*60000);
  expect(pendingIssues(now+25*60000)).toHaveLength(20);
  expect(pendingIssues(now+1465*60000)).toHaveLength(20);
  expect(pendingIssues(now+2905*60000)).toEqual([]);
  expect(data).toBeNull();
});
