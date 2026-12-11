import sys,subprocess
src,out,ranges=sys.argv[1:4]; st=sys.argv[4] if len(sys.argv)>4 else 'v:0'
def md5(f):
    r=subprocess.run(['ffmpeg','-v','error','-i',f,'-map','0:'+st,'-f','framemd5','-'],capture_output=True,text=True).stdout
    tb=None;rows=[]
    for l in r.splitlines():
        if l.startswith('#tb'): n,d=l.split()[-1].split('/'); tb=int(n)/int(d)
        elif not l.startswith('#'):
            p=[x.strip() for x in l.split(',')]; rows.append((int(p[2])*tb,p[5]))
    return rows
s=md5(src); o=md5(out)
rs=[tuple(map(float,r.split())) for r in ranges.split(';')]
exp=[h for a,b in rs for t,h in s if a-1e-6<=t<b-1e-6]
got=[h for t,h in o]
print('expected',len(exp),'got',len(got),'MATCH' if exp==got else 'DIFF')
if exp!=got:
    import difflib
    sm=difflib.SequenceMatcher(None,exp,got,autojunk=False)
    print([op for op in sm.get_opcodes() if op[0]!='equal'][:10])
    print('out first pts', [round(t,3) for t,h in o[:3]])
