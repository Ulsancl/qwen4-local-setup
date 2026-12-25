// A small local checklist inferred from the kind of edit, never generated code or a stored source excerpt.
export function edgeChecks(paths,tool){
 if(!Array.isArray(paths)||!paths.length||!tool||!['edit','write_file','replace','multi_edit','apply_patch'].includes(tool.name))return [];
 const input=tool.args||{};
 const text=[input.new_string,input.content,input.patch,input.input,...(Array.isArray(input.edits)?input.edits.slice(0,12).map(x=>x?.new_string):[])].filter(t=>typeof t==='string').map(s=>s.slice(0,16000)).join('\n');
 if(!text)return [];
 const files=paths.map(t=>t?.file||'').filter(f=>!/(?:^|[\\/])(?:tests?|__tests__|specs?|fixtures?|examples?|samples?)(?:[\\/]|$)|(?:^|[.\/_-])(?:test|spec)[_.]/i.test(f));
 if(!files.length)return [];
 const js=files.some(f=>/\.[cm]?[jt]sx?$/.test(f));
 const py=files.some(f=>/\.py$/.test(f));
 const result=[];
 if(js&&/\b(?:undefined|null)\b|\?\?|\|\||\btypeof\b/.test(text))
   result.push('선택 인자를 생략한 경우, undefined, null, 빈 문자열, 0, false 중 이 API가 받을 수 있는 값을 구분하고 프로젝트 규약에 비춰 확인하세요. 어떤 값을 같은 뜻으로 볼지는 규약에 따르세요.');
 if(py&&/\bNone\b|\b(?:get|setdefault)\s*\(|\bor\b/.test(text))
   result.push('키가 없는 경우, None, 빈 값, 0과 False를 구분해야 하는지 실제 사용 예에 비춰 확인하세요.');
 if((js||py)&&/\b(?:async|await|Promise|asyncio|Future)\b/.test(text))result.push('성공 외에 실패 후 재호출과 서로 겹치는 호출에서 상태가 남는지 확인하세요.');
 if((js||py)&&/(?:\.sort\s*\(|\bsorted\s*\(|\.reverse\s*\()/.test(text))result.push('동일한 키의 상대 순서와 원본 객체가 그대로여야 하는지 확인하세요.');
 if((js||py)&&/(?:\.split\s*\(|\.join\s*\(|\\r|\\n)/.test(text))result.push('구분자와 줄바꿈이 본문에 들어간 경우, 빈 입력과 마지막 경계도 확인하세요.');
 return result.slice(0,2);
}
