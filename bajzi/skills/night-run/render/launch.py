import sys
tmpl, out, run_sh, project, base, night, deadline, run_date = sys.argv[1:9]
src = open(tmpl).read()
for k, v in (('RUN_SH', run_sh), ('PROJECT', project), ('BASE', base), ('NIGHT_DIR', night), ('DEADLINE', deadline), ('RUN_DATE', run_date)):
    src = src.replace('{{%s}}' % k, v)   # str.replace: both sides literal
open(out, 'w', newline='\n').write(src)
