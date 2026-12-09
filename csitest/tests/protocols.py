"""Exercise author protocols as separate executables, including file reports and the live dialogue."""
from pathlib import Path
import itertools
import re
import subprocess
import sys
import tempfile

tool = Path(sys.argv[1]).resolve()
checker = Path(sys.argv[2]).resolve()

def run(mode, *args, data=b''):
	return subprocess.run([tool, mode, *args], input=data, capture_output=True, timeout=10)

def expect(run, code):
	assert run.returncode == code, (run.args, run.returncode, run.stdout, run.stderr)
	return run

valid = b'2\n0.1 3e0\nAB17\nEND'
expect(run('validate', data=valid), 0)
expect(run('validate', data=valid.replace(b'\n', b'\r\n')), 1)
for old, new, message in [(b'3e0', b'nan', b'weight'), (b'0.1', b'11', b'weight'),
		(b'AB17', b'Ab17', b'tag'), (b'END', b'EN', b'literal'), (b'END', b'END\nmore', b'line 5')]:
	assert message in expect(run('validate', data=valid.replace(old,new)), 1).stderr

generated = expect(run('generate', 'two words', '-7'), 0).stdout.split()
assert generated[:2] == [b'two', b'words']
assert sorted(map(int, generated[2:-1])) == list(range(1, 9))
assert expect(run('generate', 'two words', '-7'), 0).stdout.split() == generated
assert expect(run('generate', 'two words', '6'), 0).stdout.split() != generated
expect(run('generate', 'hello', '2x'), 1)

# A seeded generator must emit data accepted by an independently written validator.
tags = expect(run('pattern', '[A-Z]{2}[0-9]{1,4}', '27'), 0).stdout.splitlines()
assert tags and all(re.fullmatch(rb'[A-Z]{2}[0-9]{1,4}', tag) for tag in tags)
for tag in (min(tags, key=len), max(tags, key=len)):
	expect(run('validate', data=valid.replace(b'AB17', tag)), 0)

words = expect(run('pattern', r'( a | bc ){2} \| [0-1]? \ ', '912'), 0).stdout.splitlines()
assert set(words) == {a+b+b'|'+digit+b' ' for a in (b'a',b'bc') for b in (b'a',b'bc') for digit in (b'',b'0',b'1')}
assert expect(run('pattern', r'[x]{0}(a{2}){3}\.\[\]\\', '2'), 0).stdout.splitlines() == [b'aaaaaa.[]\\'] * 64
# Negation operates on bytes. The two excluded ranges leave only NUL and 'x'.
complement = b'[^'+bytes([1])+b'-w' + b'y-'+bytes([254])+b']'
binary = expect(run('pattern', complement, '7'), 0).stdout
assert set(binary[::2]) == {0, ord('x')} and binary[1::2] == b'\n'*64
for invalid in ('', '[z-a]', '[abc', 'a{3,2}', '(x|)', 'a{2,}', 'a*', 'a+', 'x{2}?',
		'(xy){33554432}', 'a{9999999999999999999999}', '(' * 65 + 'x' + ')' * 65):
	failed = expect(run('pattern', invalid, '5'), 1)
	assert not failed.stdout and b'pattern' in failed.stderr

# Cross-check all short inputs, including ambiguous boundaries, nullable group loops
# and repeated alternatives, against an independent full-match implementation.
samples = [''.join(word) for size in range(6) for word in itertools.product('ab', repeat=size)]
for rule in ('a?ab?', '(a|ab)b', '(aa|a){2,3}b?', '(a?b?)*a', '(a?|b){3}b',
		'(aa|a)+b', '((a|b){0,2}){3}', '(a{0})+', '[^a]*a', '[ab]{2,4}[ab]'):
	results = expect(run('matches', rule, data=('\n'.join(samples)+'\n').encode()), 0).stdout.splitlines()
	assert results == [b'1' if re.fullmatch(rule, word) else b'0' for word in samples], rule
for rule, text in [('a+a', b'a'*1000000), ('(ab)+', b'ab'*50000),
		('(a?){999999999}', b'aaa'), ('a{50000000}', b'aaa')]:
	expected = b'0' if rule == 'a{50000000}' else b'1'
	assert expect(run('matches', rule, data=text), 0).stdout.splitlines() == [expected]

# Check the dataset a generator actually emits, including extreme endpoints and CLI errors.
def sample(method, *args):
	lines = expect(run('sample', method, *args, '345'), 0).stdout.splitlines()
	return [tuple(map(int, row.split())) for row in lines]

perms = set(itertools.permutations(range(-1, 2)))
assert set(sample('partners','-n3','--low','-1','--draws=300')) == perms
assert set(sample('distinct','-n3','--low=-1','--high=1','--draws=300')) == perms
lo, hi = -(2**63), 2**63-1
row, = sample('distinct','--n=1e3',f'--low={lo}',f'--high={hi}')
assert len(set(row)) == len(row) == 1000 and min(row) >= lo and max(row) <= hi
assert sample('partners','-n1',f'--low={hi}') == [(hi,)]
parts = sample('split','-n3','--low=-1','--high=2','--draws=500')
assert set(parts) == {(a,b,2-a-b) for a in range(-1,5) for b in range(-1,5) if 2-a-b >= -1}
extreme, = sample('split','-n2','--low=0',f'--high={hi}')
assert min(extreme) >= 0 and sum(extreme) == hi
assert sample('split','-n0','--high=0') == [()]
assert set(sample('pick','--draws=128','--low=-8','--high=200')) == {(-8,),(200,)}
assert sample('pick','--draws=128','--low=-8','--high=200','--bias=80').count((200,)) > 100
umax = 2**64-1
def unsigned(*args):
	return list(map(int,expect(run('unsigned',*args,'37'),0).stdout.splitlines()))
assert set(unsigned(f'--low={umax-2}')) == {umax-2,umax-1,umax}
wide = unsigned('--mixed')
assert min(wide) < 2**63 <= max(wide) <= umax
assert min(unsigned('--bias=200')) > 2**63
assert max(unsigned('--bias=-200')) < 2**63
expect(run('unsigned',f'--low={umax}','--high=0','37'),1)
for bias in [-2147483648,-50,-3,0,3,50,2147483647]:
	draws = [x for x, in sample('bias', '--draws=1000','--high=100',f'--bias={bias}')]
	assert min(draws) >= 0 and max(draws) <= 100
	mean = sum(draws)/len(draws)
	assert mean < 30 if bias < 0 else mean > 70 if bias > 0 else 40 < mean < 60
floats = list(map(float, expect(run('real','--low=-2e50','--high=9.5','--bias=1','7'),0).stdout.split()))
assert len(set(floats)) > 100 and all(-2e50 <= v < 9.5 for v in floats)
assert sample('split','-n2','--low=-10', '--high=-1.6e1', '--sorted')[0] in [
	(-10,-6),(-9,-7),(-8,-8)]
label = expect(run('sample','partners','--n=1','--','--literal label','4'),0).stdout
assert label == b'--literal label 0\n'
for method,args,error in [
	('split',['-n3','--low=1','--high=2'],'minimum'), ('distinct',['-n3'],'interval'),
	('partners',['-n2',f'--low={hi}'],'interval'), ('partners',['-n-1'],'unused'),
	('partners',['--n=-1'],'interval'), ('partners',['--n=0.99'],'--n'),
	('partners',['--n=1e99'],'--n'), ('partners',['--sorted=maybe'],'sorted'),
	('split',['--drwas=3'],'drwas'), ('split',['--n=2','-n3'],'duplicate')]:
	failed = expect(run('sample',method,*args,'4'),1)
	assert not failed.stdout and error.encode() in failed.stderr, (args,failed.stderr)
expect(run('real','--low=inf','--high=3','4'),1)
expect(run('real','--low=2','4'),1)

with tempfile.TemporaryDirectory() as tmp:
	i,o,a,r = [Path(tmp)/n for n in ('input','output','answer','report')]
	i.write_text('7')
	def check(mode, expected, submitted, status):
		a.write_text(expected)
		o.write_text(submitted)
		if mode == 'partial':
			expect(run(mode,i,o,a,r),status)
		else:
			expect(subprocess.run([checker,mode,i,o,a,r], capture_output=True, timeout=10),status)

	for mode, expected, good, wrong in [
		('lcmp','a b\nc',' a  b\nc','a\nb c'), ('fcmp','a b\nc','a b\nc','a  b\nc'),
		('wcmp','a b\nc','a\nb c','a b c d'), ('yesno','NO','no','YES'),
		('nyesno','Yes NO','yes no','yes yes'), ('icmp','-3','-3','3'),
		('ncmp','1 2','1\n2','2 1'), ('uncmp','1 2 2','2 1 2','1 1 2'),
		('dcmp','10000','10000.005','10001'), ('rcmp4','1 2','1 2.0001','1 2.01'),
		('rcmp6','1 2','1 2.000001','1 2.00001'), ('rcmp9','1 2','1 2.000000001','1 2.00000001'),
	]:
		check(mode, expected, good, 0)
		check(mode, expected, wrong, 1)
	# A misspelled builtin is an author error, even when both files are empty.
	for answer, output in [('', ''), ('', 'extra'), ('answer', '')]:
		check('unknown-checker', answer, output, 3)
	for invalid in ('01', '-0', '7x', '2147483648'):
		check('icmp', '7', invalid, 2)
		check('icmp', invalid, '7', 3)
	check('ncmp', '-9223372036854775808 9223372036854775807', '-9223372036854775808\n9223372036854775807', 0)
	check('ncmp', '1', '1 2', 1)
	check('rcmp6', '1', '1 2', 2)
	check('rcmp6', '1 2', '1', 2)
	check('icmp', '7 extra', '7', 3)
	check('partial', '', '10 extra', 2)
	check('yesno','yes','maybe',2)
	check('yesno','maybe','yes',3)
	check('icmp','7','7 extra',2)
	check('partial','', '10',7)
	assert float(r.read_text().split()[0]) == 2.5
	a.write_text('14')
	trial = expect(run('interact',i,o,a,r,data=b'14\n'),0)
	assert trial.stdout == b'7\n' and o.read_text() == '14\n'
	expect(run('interact',i,o,a,r,data=b'13\n'),1)
	expect(run('interact',i,o,a,r,data=b'bad\n'),2)
