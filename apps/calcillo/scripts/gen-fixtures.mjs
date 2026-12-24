// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Conformance corpus generator: writes each case to its own sheet of an xlsx (inputs in A1:E9,
// formula in F10), lets headless LibreOffice recalculate it, and stores the cached results as
// src/__tests__/fixtures/functions.json. Run from apps/calcillo: `node scripts/gen-fixtures.mjs`;
// with `--dry` it only prints the number of cases per family and the thinly covered functions.
// Volatile NOW TODAY RAND RANDBETWEEN get no fixtures (funcs.test.ts covers them).

import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import ExcelJS from 'exceljs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const OUT = join(ROOT, 'src/__tests__/fixtures/functions.json')
const SOFFICE = process.env.SOFFICE || 'soffice'

// Input sets (A1 → literal)
const N = { A1: 1, A2: 2, A3: 3, A4: 4, A5: 5 }
// No boolean inputs: LibreOffice stores them as numbers, so ranges would count them
const M = { A1: 10, A2: 'x', A3: 'y', A5: -2.5 } // A4 blank
const T = {
	A1: 'apple',
	A2: 'banana',
	A3: 'cherry',
	A4: 'date',
	A5: 'fig',
	B1: 10,
	B2: 20,
	B3: 30,
	B4: 40,
	B5: 50,
	C1: 'a',
	C2: 'b',
	C3: 'a',
	C4: 'c',
	C5: 'b'
}
const H = { A1: 'a', B1: 'b', C1: 'c', A2: 1, B2: 2, C2: 3 }
const L = { A1: 1, A2: 2, A3: 3, A4: 4, A5: 5, B1: 'a', B2: 'b', B3: 'c', B4: 'd', B5: 'e' }
const S = { A1: 'Hello World', A2: '  some  text ', A3: 'abc' }
const P = { A1: 1, A2: 2, A3: 3, B1: 4, B2: 5, B3: 6 }
// Pairs with a text in the first range and a blank in the second
const Q = { A1: 1, A2: 'x', A3: 3, A4: 4, A5: 7, B1: 2, B2: 9, B4: 5, B5: 6 }
const R = { A1: 1, B1: 2, C1: 2, D1: 4, E1: 7 } // a tie
// Cash flows with their dates; DB lacks one amount, G goes from profit to loss and back
const D = {
	A1: -100,
	A2: 30,
	A3: 40,
	A4: 50,
	A5: 20,
	B1: 45292,
	B2: 45383,
	B3: 45474,
	B4: 45566,
	B5: 45657
}
const DB = { ...D, A3: 'x' }
const G = { A1: -120, A2: 40, A3: -10, A5: 150 }

/** Cases our engine is known to evaluate differently, with the reason */
const KNOWN = {
	'=INDIRECT("R2C1",FALSE)':
		'R1C1 reference style is not supported (ponytail in engine/funcs/lookup.ts)'
}

/**
 * Where LibreOffice disagrees with Excel, the fixture carries Excel's result (calcillo follows
 * Excel): LO turns invalid arguments into #VALUE! where Excel says #NUM!/#REF!, rejects text
 * numbers in direct SUM/MAX arguments, and has no boolean type (TRUE renders as 1). It also skips
 * unusable XNPV/XIRR entries, returns the smallest MODE on a tie, and has UTF-8 for CHAR/CODE.
 * Keyed by formula text, so a formula that also runs on other inputs needs its own spelling.
 */
const EXCEL = {
	'=SUM(1,"2",TRUE)': 4,
	'=MAX(1,"7",3)': 7,
	'=POWER(0,-1)': { err: '#DIV/0!' },
	'=SQRT(-1)': { err: '#NUM!' },
	'=LN(0)': { err: '#NUM!' },
	'=LOG(-1)': { err: '#NUM!' },
	'=LOG10(0)': { err: '#NUM!' },
	'=LARGE(A1:A5,6)': { err: '#NUM!' },
	'=SMALL(A1:A5,6)': { err: '#NUM!' },
	'=VLOOKUP("apple",A1:B5,3,FALSE)': { err: '#REF!' },
	'=OFFSET(A1,-1,0)': { err: '#REF!' },
	'=CONCAT(TRUE,"x")': 'TRUEx',
	'=LOWER(TRUE)': 'true',
	'=DATEDIF(DATE(2024,3,5),DATE(2020,1,1),"D")': { err: '#NUM!' },
	'=ATAN2(0,0)': { err: '#DIV/0!' },
	'=COT(0)': { err: '#DIV/0!' },
	'=CSC(0)': { err: '#DIV/0!' },
	'=QUOTIENT(5,0)': { err: '#DIV/0!' },
	'=NPV(-1,1,2)': { err: '#DIV/0!' },
	'=COVARIANCE.S(A1,B1)': { err: '#DIV/0!' },
	'=FACT(-1)': { err: '#NUM!' },
	'=FACT(171)': { err: '#NUM!' },
	'=COMBIN(3,5)': { err: '#NUM!' },
	'=PERMUT(3,5)': { err: '#NUM!' },
	'=GCD(-2,4)': { err: '#NUM!' },
	'=LCM(-2,4)': { err: '#NUM!' },
	'=MROUND(5,-2)': { err: '#NUM!' },
	'=BASE(7,1)': { err: '#NUM!' },
	'=BASE(-1,2)': { err: '#NUM!' },
	'=DECIMAL("12",2)': { err: '#NUM!' },
	'=DECIMAL("1",99)': { err: '#NUM!' },
	'=XNPV(0.09,A1:A5,B1:B4)': { err: '#NUM!' },
	'=XIRR(A2:A5,B2:B5)': { err: '#NUM!' },
	'=RATE(0,-100,800)': { err: '#NUM!' },
	'=IPMT(0.1,6,5,8000)': { err: '#NUM!' },
	'=PPMT(0.1,0,5,8000)': { err: '#NUM!' },
	'=SYD(30000,7500,10,11)': { err: '#NUM!' },
	'=DB(1000000,100000,6,7)': { err: '#NUM!' },
	'=DDB(2400,300,10,11)': { err: '#NUM!' },
	'=EFFECT(0.1,0)': { err: '#NUM!' },
	'=NOMINAL(0.1,0)': { err: '#NUM!' },
	'=CUMIPMT(0.01,12,1000,5,2,0)': { err: '#NUM!' },
	'=CUMPRINC(0.01,12,1000,1,13,0)': { err: '#NUM!' },
	'=RRI(0,1,2)': { err: '#NUM!' },
	'=PDURATION(0,1,2)': { err: '#NUM!' },
	'=PERCENTILE(A1:A5,1.1)': { err: '#NUM!' },
	'=PERCENTILE.INC(A4,0.5)': { err: '#NUM!' },
	'=PERCENTILE.EXC(A1:A5,0.01)': { err: '#NUM!' },
	'=QUARTILE(A1:A5,5)': { err: '#NUM!' },
	'=QUARTILE.INC(B1:B5,-1)': { err: '#NUM!' },
	'=QUARTILE.EXC(B1:B5,0)': { err: '#NUM!' },
	'=GEOMEAN(1,0)': { err: '#NUM!' },
	'=HARMEAN(1,-1)': { err: '#NUM!' },
	'=TRIMMEAN(B1:B5,1)': { err: '#NUM!' },
	'=STANDARDIZE(42,40,0)': { err: '#NUM!' },
	'=NORMDIST(42,40,0,TRUE)': { err: '#NUM!' },
	'=NORM.DIST(1,0,-1,TRUE)': { err: '#NUM!' },
	'=NORMINV(0,40,1.5)': { err: '#NUM!' },
	'=NORM.INV(0.5,3,0)': { err: '#NUM!' },
	'=NORMSINV(1)': { err: '#NUM!' },
	'=NORM.S.INV(0)': { err: '#NUM!' },
	'=CONFIDENCE(0,2.5,50)': { err: '#NUM!' },
	'=CONFIDENCE.NORM(0.1,1,0)': { err: '#NUM!' },
	'=WEEKNUM(DATE(2024,1,1),5)': { err: '#NUM!' },
	'=YEARFRAC(1000,2000,5)': { err: '#NUM!' },
	'=SUMX2MY2(A1:A3,B1:B2)': { err: '#N/A' },
	'=MODE(A1:A5)': { err: '#N/A' },
	'=MODE.SNGL(1,2,3)': { err: '#N/A' },
	'=PERCENTRANK(A1:A5,9)': { err: '#N/A' },
	'=PERCENTRANK.INC(A1:E1,0)': { err: '#N/A' },
	'=CORREL(A1:A3,B1:B2)': { err: '#N/A' },
	'=COVARIANCE.P(A1:A3,B1:B2)': { err: '#N/A' },
	'=FORECAST(6,A1:A2,B1:B5)': { err: '#N/A' },
	'=SLOPE(A1:A3,B1:B2)': { err: '#N/A' },
	'=RSQ(A1:A3,B1:B2)': { err: '#N/A' },
	'=CHAR(0)': { err: '#VALUE!' },
	'=CODE("")': { err: '#VALUE!' },
	'=UNICHAR(0)': { err: '#VALUE!' },
	'=SUMXMY2(A1:A5,B1:B5)': 3,
	'=ARABIC(" mcmxii ")': 1912,
	'=ARABIC("-LVII")': -57,
	'=MODE(5,3,5,3)': 5,
	'=CHAR(128)': '€',
	'=CHAR(233)': 'é',
	'=CODE("€")': 128,
	'=CODE("é")': 233,
	'=FIXED(1.005,2)': '1.01',
	'=DOLLAR(-1234.567)': '($1,234.57)',
	'=NUMBERVALUE("3.5%")': 0.035,
	'=NUMBERVALUE(" 1 234.5 ")': 1234.5,
	'=NUMBERVALUE("")': 0,
	'=TYPE(TRUE)': 4,
	'=IRR(A1:A4)': { err: '#NUM!' },
	'=MIRR(A1:A4,0.1,0.12)': { err: '#DIV/0!' },
	'=XNPV(0.1,A1:A5,B1:B5)': { err: '#VALUE!' },
	'=XIRR(A1:A5,B1:B5,0.2)': { err: '#VALUE!' }
}

/** [formula, inputs?] */
const CASES = [
	// Math
	['=SUM(A1:A5)', N],
	['=SUM(A1:A5,10)', N],
	['=SUM(A1:A5)', M],
	['=SUM(1,"2",TRUE)'],
	['=SUMPRODUCT(A1:A3,B1:B3)', P],
	['=SUMPRODUCT(A1:A5)', N],
	['=SUMPRODUCT((A1:A5>2)*A1:A5)', N],
	['=PRODUCT(A1:A5)', N],
	['=PRODUCT(2,3,4)'],
	['=PRODUCT(A1:A5)', M],
	['=ABS(-3)'],
	['=ABS(A5)', M],
	['=ABS("x")'],
	['=ROUND(2.345,2)'],
	['=ROUND(-2.5,0)'],
	['=ROUND(1234.5,-2)'],
	['=ROUNDUP(2.341,2)'],
	['=ROUNDUP(-2.1,0)'],
	['=ROUNDUP(1234,-2)'],
	['=ROUNDDOWN(2.349,2)'],
	['=ROUNDDOWN(-2.9,0)'],
	['=ROUNDDOWN(1299,-2)'],
	['=INT(2.7)'],
	['=INT(-2.3)'],
	['=INT(A5)', M],
	['=TRUNC(2.7)'],
	['=TRUNC(-2.7)'],
	['=TRUNC(3.14159,2)'],
	['=MOD(10,3)'],
	['=MOD(-10,3)'],
	['=MOD(10,0)'],
	['=MOD(5.5,2)'],
	['=POWER(2,10)'],
	['=POWER(9,0.5)'],
	['=POWER(0,-1)'],
	['=SQRT(16)'],
	['=SQRT(2)'],
	['=SQRT(-1)'],
	['=EXP(0)'],
	['=EXP(1)'],
	['=EXP(-2)'],
	['=LN(1)'],
	['=LN(10)'],
	['=LN(0)'],
	['=LOG(100)'],
	['=LOG(8,2)'],
	['=LOG(-1)'],
	['=LOG10(1000)'],
	['=LOG10(0.01)'],
	['=LOG10(0)'],
	['=PI()'],
	['=PI()*2'],
	['=ROUND(PI(),4)'],
	['=SIGN(-5)'],
	['=SIGN(0)'],
	['=SIGN(3.2)'],
	['=CEILING(2.3,1)'],
	['=CEILING(7,5)'],
	['=CEILING(-2.5,-1)'],
	['=FLOOR(2.7,1)'],
	['=FLOOR(7,5)'],
	['=FLOOR(-2.5,-1)'],
	// Stats
	['=AVERAGE(A1:A5)', N],
	['=AVERAGE(A1:A5)', M],
	['=AVERAGE(A4)', M],
	['=AVERAGEIF(C1:C5,"a",B1:B5)', T],
	['=AVERAGEIF(B1:B5,">25")', T],
	['=AVERAGEIF(C1:C5,"z",B1:B5)', T],
	['=AVERAGEIFS(B1:B5,C1:C5,"b")', T],
	['=AVERAGEIFS(B1:B5,C1:C5,"a",B1:B5,">15")', T],
	['=AVERAGEIFS(B1:B5,A1:A5,"*an*")', T],
	['=MIN(A1:A5)', N],
	['=MIN(A1:A5)', M],
	['=MIN(A4)', M],
	['=MAX(A1:A5)', N],
	['=MAX(A1:A5)', M],
	['=MAX(1,"7",3)'],
	['=MEDIAN(A1:A5)', N],
	['=MEDIAN(1,2,3,4)'],
	['=MEDIAN(A1:A5)', M],
	['=COUNT(A1:A5)', N],
	['=COUNT(A1:A5)', M],
	['=COUNT(1,"2","x",TRUE)'],
	['=COUNTA(A1:A5)', N],
	['=COUNTA(A1:A5)', M],
	['=COUNTA(1,"",FALSE)'],
	['=COUNTBLANK(A1:A5)', M],
	['=COUNTBLANK(A1:A5)', N],
	['=COUNTBLANK(A1:B2)', { A1: 1 }],
	['=COUNTIF(C1:C5,"a")', T],
	['=COUNTIF(B1:B5,">=30")', T],
	['=COUNTIF(A1:A5,"?????")', T],
	['=COUNTIF(A1:A5,"<>apple")', T],
	['=COUNTIFS(C1:C5,"b",B1:B5,">30")', T],
	['=COUNTIFS(C1:C5,"a")', T],
	['=COUNTIFS(B1:B5,">10",B1:B5,"<50")', T],
	['=SUMIF(C1:C5,"a",B1:B5)', T],
	['=SUMIF(B1:B5,">20")', T],
	['=SUMIF(A1:A5,"c*",B1:B5)', T],
	['=SUMIFS(B1:B5,C1:C5,"b")', T],
	['=SUMIFS(B1:B5,C1:C5,"a",B1:B5,"<20")', T],
	['=SUMIFS(B1:B5,A1:A5,"<c")', T],
	['=STDEV(A1:A5)', N],
	['=STDEV(2,4,4,4,5,5,7,9)'],
	['=STDEV(1)'],
	['=LARGE(A1:A5,2)', N],
	['=LARGE(A1:A5,1)', N],
	['=LARGE(A1:A5,6)', N],
	['=SMALL(A1:A5,2)', N],
	['=SMALL(A1:A5,1)', N],
	['=SMALL(A1:A5,6)', N],
	['=RANK(3,A1:A5)', N],
	['=RANK(3,A1:A5,1)', N],
	['=RANK(5,A1:A5)', N],
	['=RANK(6,A1:A5)', N],
	// Logic
	['=IF(A1>2,"big","small")', N],
	['=IF(FALSE,1)'],
	['=IF(1,2,3)'],
	['=IF(1/0>1,1,2)'],
	['=IFS(A1=1,"one",TRUE,"other")', N],
	['=IFS(A1=2,"two",A2=2,"a2")', N],
	['=IFS(FALSE,1)'],
	['=IFERROR(1/0,"err")'],
	['=IFERROR(5,"err")'],
	['=IFERROR(NA(),0)'],
	['=IFNA(NA(),"na")'],
	['=IFNA(1/0,"na")'],
	['=IFNA(3,"na")'],
	['=AND(TRUE,1)'],
	['=AND(A1:A5)', N],
	['=AND(TRUE,FALSE)'],
	['=AND(1/0,FALSE)'],
	['=OR(FALSE,0)'],
	['=OR(A1>4,A5>4)', N],
	['=OR(FALSE,TRUE)'],
	['=NOT(TRUE)'],
	['=NOT(0)'],
	['=NOT("x")'],
	['=XOR(TRUE,TRUE)'],
	['=XOR(TRUE,FALSE)'],
	['=XOR(1,1,1)'],
	['=SWITCH(2,1,"a",2,"b")'],
	['=SWITCH(3,1,"a","def")'],
	['=SWITCH(3,1,"a")'],
	['=CHOOSE(2,"a","b","c")'],
	['=CHOOSE(4,"a","b")'],
	['=SUM(CHOOSE(1,A1:A2,A3:A5))', N],
	['=TRUE()'],
	['=FALSE()'],
	['=TRUE()+1'],
	// Lookup
	['=VLOOKUP("cherry",A1:B5,2,FALSE)', T],
	['=VLOOKUP("zzz",A1:B5,2,FALSE)', T],
	['=VLOOKUP("coconut",A1:B5,2,TRUE)', T],
	['=VLOOKUP("fig",A1:C5,3,FALSE)', T],
	['=VLOOKUP("apple",A1:B5,3,FALSE)', T],
	['=HLOOKUP("b",A1:C2,2,FALSE)', H],
	['=HLOOKUP("d",A1:C2,2,FALSE)', H],
	['=HLOOKUP("bb",A1:C2,2,TRUE)', H],
	['=XLOOKUP("date",A1:A5,B1:B5)', T],
	['=XLOOKUP("zz",A1:A5,B1:B5,"none")', T],
	['=XLOOKUP(35,B1:B5,A1:A5,,-1)', T],
	['=XLOOKUP(35,B1:B5,A1:A5,,1)', T],
	['=LOOKUP(3.5,A1:A5,B1:B5)', L],
	['=LOOKUP(0,A1:A5,B1:B5)', L],
	['=LOOKUP(9,A1:A5,B1:B5)', L],
	['=LOOKUP(2,A1:B5)', L],
	['=INDEX(A1:B5,3,2)', T],
	['=INDEX(B1:B5,4)', T],
	['=INDEX(A1:B5,6,1)', T],
	['=SUM(INDEX(A1:B5,0,2))', T],
	['=MATCH("date",A1:A5,0)', T],
	['=MATCH(25,B1:B5,1)', T],
	['=MATCH("zz",A1:A5,0)', T],
	['=MATCH("b*",A1:A5,0)', T],
	['=ROW()'],
	['=ROW(C3)'],
	['=ROW(A2:A5)'],
	['=COLUMN()'],
	['=COLUMN(D1)'],
	['=COLUMN(B1:D1)'],
	['=ROWS(A1:B5)'],
	['=ROWS(A1)'],
	['=ROWS({1;2;3})'],
	['=COLUMNS(A1:C2)'],
	['=COLUMNS(A1)'],
	['=COLUMNS({1,2,3,4})'],
	['=OFFSET(A1,2,0)', N],
	['=SUM(OFFSET(A1,1,0,3,1))', N],
	['=OFFSET(A1,-1,0)', N],
	['=INDIRECT("A3")', N],
	['=SUM(INDIRECT("A1:A"&3))', N],
	['=INDIRECT("R2C1",FALSE)', N],
	['=INDIRECT("bad!!")', N],
	['=ADDRESS(2,3)'],
	['=ADDRESS(2,3,4)'],
	['=ADDRESS(1,1,2)'],
	['=ADDRESS(1,1,1,TRUE,"Sheet2")'],
	// Text
	['=CONCAT("a","b",1)'],
	['=CONCAT(A1:A3)', S],
	['=CONCAT(TRUE,"x")'],
	['=CONCATENATE("a","-","b")'],
	['=CONCATENATE(A3,1.5)', S],
	['=CONCATENATE("")'],
	['=TEXTJOIN("-",TRUE,"a","","b")'],
	['=TEXTJOIN("-",FALSE,"a","","b")'],
	['=TEXTJOIN(", ",TRUE,A1:A3)', S],
	['=LEFT(A1,5)', S],
	['=LEFT(A1)', S],
	['=LEFT(A1,-1)', S],
	['=LEFT(12345,2)'],
	['=RIGHT(A1,5)', S],
	['=RIGHT(A3)', S],
	['=RIGHT(A3,10)', S],
	['=MID(A1,7,5)', S],
	['=MID(A1,20,2)', S],
	['=MID(A1,0,2)', S],
	['=LEN(A1)', S],
	['=LEN("")'],
	['=LEN(123.5)'],
	['=TRIM(A2)', S],
	['=TRIM("  a  ")'],
	['=TRIM("a b")'],
	['=UPPER(A1)', S],
	['=UPPER("ábc")'],
	['=UPPER(1)'],
	['=LOWER(A1)', S],
	['=LOWER("ÁBC")'],
	['=LOWER(TRUE)'],
	['=PROPER("hello wORLD")'],
	['=PROPER("o\'neil")'],
	['=PROPER("a1b c")'],
	['=TEXT(1234.567,"#,##0.00")'],
	['=TEXT(0.25,"0%")'],
	['=TEXT(45356,"yyyy-mm-dd")'],
	['=TEXT(3.14159,"0.0")'],
	['=SUBSTITUTE("a-b-c","-","+")'],
	['=SUBSTITUTE("a-b-c","-","+",2)'],
	['=SUBSTITUTE("aaa","a","")'],
	['=REPLACE("abcdef",2,3,"X")'],
	['=REPLACE("abc",4,0,"d")'],
	['=REPLACE("abc",1,1,"")'],
	['=FIND("o",A1)', S],
	['=FIND("o",A1,6)', S],
	['=FIND("z",A1)', S],
	['=FIND("h",A1)', S],
	['=SEARCH("w",A1)', S],
	['=SEARCH("o?l",A1)', S],
	['=SEARCH("z",A1)', S],
	['=SEARCH("l*d",A1)', S],
	['=VALUE("123")'],
	['=VALUE("1.5e2")'],
	['=VALUE("abc")'],
	['=VALUE("12%")'],
	['=REPT("ab",3)'],
	['=REPT("x",0)'],
	['=REPT("x",-1)'],
	['=EXACT("a","a")'],
	['=EXACT("a","A")'],
	['=EXACT(1,"1")'],
	// Date (no serials before 1900-03-01: LibreOffice has no 1900-02-29)
	['=DATE(2024,3,5)'],
	['=DATE(2024,13,1)'],
	['=DATE(2024,1,0)'],
	['=TIME(12,0,0)'],
	['=TIME(6,30,0)'],
	['=TIME(25,0,0)'],
	['=DATEVALUE("2024-03-05")'],
	['=DATEVALUE("3/5/2024")'],
	['=DATEVALUE("abc")'],
	['=DAY(45356)'],
	['=DAY(DATE(2024,2,29))'],
	['=DAY(45657)'],
	['=MONTH(45356)'],
	['=MONTH(DATE(2023,12,31))'],
	['=MONTH(45658)'],
	['=YEAR(45356)'],
	['=YEAR(DATE(1999,6,1))'],
	['=YEAR(1000)'],
	['=HOUR(0.5)'],
	['=HOUR(45356.75)'],
	['=HOUR(TIME(23,59,59))'],
	['=MINUTE(TIME(10,45,0))'],
	['=MINUTE(0.5)'],
	['=MINUTE(45356.0104166667)'],
	['=WEEKDAY(45356)'],
	['=WEEKDAY(45356,2)'],
	['=WEEKDAY(45356,3)'],
	['=EDATE(45356,1)'],
	['=EDATE(DATE(2024,1,31),1)'],
	['=EDATE(45356,-12)'],
	['=EOMONTH(45356,0)'],
	['=EOMONTH(45356,1)'],
	['=EOMONTH(DATE(2024,1,15),-1)'],
	['=DATEDIF(DATE(2020,1,15),DATE(2024,3,5),"Y")'],
	['=DATEDIF(DATE(2020,1,15),DATE(2024,3,5),"M")'],
	['=DATEDIF(DATE(2020,1,15),DATE(2024,3,5),"D")'],
	['=DATEDIF(DATE(2024,3,5),DATE(2020,1,1),"D")'],
	['=NETWORKDAYS(DATE(2024,3,1),DATE(2024,3,31))'],
	['=NETWORKDAYS(DATE(2024,3,4),DATE(2024,3,8),DATE(2024,3,6))'],
	['=NETWORKDAYS(DATE(2024,3,8),DATE(2024,3,4))'],
	// Info
	['=ISBLANK(A4)', M],
	['=ISBLANK(A1)', M],
	['=ISBLANK("")'],
	['=ISNUMBER(A1)', M],
	['=ISNUMBER(A2)', M],
	['=ISNUMBER("1")'],
	['=ISTEXT(A2)', M],
	['=ISTEXT(A1)', M],
	['=ISTEXT(A4)', M],
	['=ISERROR(1/0)'],
	['=ISERROR(NA())'],
	['=ISERROR(1)'],
	['=ISNA(NA())'],
	['=ISNA(1/0)'],
	['=ISNA(MATCH(99,A1:A5,0))', M],
	['=NA()'],
	['=NA()+1'],
	['=COUNT(NA())'],
	// Other
	['=PMT(0.05/12,360,200000)'],
	['=PMT(0,10,1000)'],
	['=PMT(0.1,5,1000,0,1)'],
	// More math
	['=SIN(1)'],
	['=SIN("x")'],
	['=COS(0)'],
	['=COS(2)'],
	['=TAN(1)'],
	['=TAN(0)'],
	['=ASIN(0.5)'],
	['=ASIN(2)'],
	['=ACOS(0.5)'],
	['=ACOS(2)'],
	['=ATAN(1)'],
	['=ATAN(-3)'],
	['=ATAN2(1,2)'],
	['=ATAN2(-1,-1)'],
	['=ATAN2(0,0)'],
	['=SINH(1)'],
	['=SINH(-2)'],
	['=COSH(1)'],
	['=COSH(0)'],
	['=TANH(0.5)'],
	['=TANH(-3)'],
	['=COT(1)'],
	['=COT(0)'],
	['=SEC(1)'],
	['=SEC(0)'],
	['=CSC(1)'],
	['=CSC(0)'],
	['=DEGREES(PI())'],
	['=DEGREES(1)'],
	['=RADIANS(180)'],
	['=RADIANS(-45)'],
	['=FACT(5)'],
	['=FACT(0)'],
	['=FACT(5.9)'],
	['=FACT(-1)'],
	['=FACT(171)'],
	['=COMBIN(8,2)'],
	['=COMBIN(49,6)'],
	['=COMBIN(3,5)'],
	['=PERMUT(10,3)'],
	['=PERMUT(5,5)'],
	['=PERMUT(3,5)'],
	['=GCD(24,36)'],
	['=GCD(5,0)'],
	['=GCD(A1:A5)', N],
	['=GCD(-2,4)'],
	['=LCM(4,6)'],
	['=LCM(A1:A5)', N],
	['=LCM(5,0)'],
	['=LCM(-2,4)'],
	['=EVEN(1.5)'],
	['=EVEN(-1)'],
	['=EVEN(2)'],
	['=EVEN(0)'],
	['=ODD(1.5)'],
	['=ODD(2)'],
	['=ODD(-2)'],
	['=ODD(0)'],
	['=MROUND(10,3)'],
	['=MROUND(-10,-3)'],
	['=MROUND(1.3,0.2)'],
	['=MROUND(5,-2)'],
	['=MROUND(5,0)'],
	['=QUOTIENT(5,2)'],
	['=QUOTIENT(-10,3)'],
	['=QUOTIENT(5,0)'],
	['=SUMSQ(3,4)'],
	['=SUMSQ(A1:A5)', M],
	['=SUMX2MY2(A1:A3,B1:B3)', P],
	['=SUMX2MY2(A1:A5,B1:B5)', Q],
	['=SUMX2MY2(A1:A3,B1:B2)', P],
	['=SUMX2PY2(A1:A3,B1:B3)', P],
	['=SUMX2PY2(A1:A5,B1:B5)', Q],
	['=SUMXMY2(A1:A3,B1:B3)', P],
	['=SUMXMY2(A1:A5,B1:B5)', Q],
	['=SUBTOTAL(9,A1:A5)', N],
	['=SUBTOTAL(1,A1:A5)', M],
	['=SUBTOTAL(103,A1:A5)', M],
	['=SUBTOTAL(104,A1:A3,B1:B3)', P],
	['=SUBTOTAL(7,A1:A5)', N],
	['=SUBTOTAL(11,A1:A5)', N],
	['=SUBTOTAL(12,A1:A5)', N],
	['=ROMAN(499)'],
	['=ROMAN(499,1)'],
	['=ROMAN(499,2)'],
	['=ROMAN(499,3)'],
	['=ROMAN(499,4)'],
	['=ROMAN(1999,2)'],
	['=ROMAN(2024)'],
	['=ROMAN(0)'],
	['=ROMAN(4000)'],
	['=ROMAN(-1)'],
	['=ARABIC("MCMXII")'],
	['=ARABIC(" mcmxii ")'],
	['=ARABIC("-LVII")'],
	['=ARABIC("LDVLIV")'],
	['=ARABIC("ABC")'],
	['=ARABIC("")'],
	['=BASE(7,2)'],
	['=BASE(255,16,4)'],
	['=BASE(100,36)'],
	['=BASE(7,1)'],
	['=BASE(-1,2)'],
	['=DECIMAL("FF",16)'],
	['=DECIMAL("111",2)'],
	['=DECIMAL("zap",36)'],
	['=DECIMAL("12",2)'],
	['=DECIMAL("1",99)'],
	// Finance
	['=FV(0.06/12,10,-200,-500,1)'],
	['=FV(0.01,12,-100)'],
	['=FV(0,12,-100,-50)'],
	['=PV(0.08/12,240,500)'],
	['=PV(0.05,10,-100,1000,1)'],
	['=PV(0,10,-5)'],
	['=NPV(0.1,-10000,3000,4200,6800)'],
	['=NPV(0.1,A1:A5)', M],
	['=NPV(0,1,2,3)'],
	['=NPV(-1,1,2)'],
	['=IRR(A1:A5)', D],
	['=IRR(A1:A5,0.3)', D],
	['=IRR(A1:A4)', N],
	['=IRR(A1:A5)', G],
	['=XNPV(0.09,A1:A5,B1:B5)', D],
	['=XNPV(0.1,A1:A5,B1:B5)', DB],
	['=XNPV(0.09,A1:A5,B1:B4)', D],
	['=XIRR(A1:A5,B1:B5)', D],
	['=XIRR(A1:A5,B1:B5,0.5)', D],
	['=XIRR(A1:A5,B1:B5,0.2)', DB],
	['=XIRR(A2:A5,B2:B5)', D],
	['=RATE(48,-200,8000)'],
	['=RATE(10,-100,800,0,1)'],
	['=RATE(360,-1200,200000)'],
	['=RATE(12,-100,1200)'],
	['=RATE(0,-100,800)'],
	['=NPER(0.12/12,-100,-1000,10000,1)'],
	['=NPER(0.01,-100,1000)'],
	['=NPER(0,-100,1000)'],
	['=NPER(0.1,-1,1000)'],
	['=IPMT(0.1/12,1,36,8000)'],
	['=IPMT(0.1,3,3,8000)'],
	['=IPMT(0.1,2,5,8000,0,1)'],
	['=IPMT(0.1,6,5,8000)'],
	['=PPMT(0.1/12,1,24,2000)'],
	['=PPMT(0.08,10,10,200000)'],
	['=PPMT(0.1,1,5,8000,0,1)'],
	['=PPMT(0.1,0,5,8000)'],
	['=SLN(30000,7500,10)'],
	['=SLN(1000,0,0)'],
	['=SYD(30000,7500,10,1)'],
	['=SYD(30000,7500,10,10)'],
	['=SYD(30000,7500,10,11)'],
	['=DB(1000000,100000,6,1,7)'],
	['=DB(1000000,100000,6,4,7)'],
	['=DB(1000000,100000,6,7,7)'],
	['=DB(1000000,100000,6,6)'],
	['=DB(1000000,100000,6,7)'],
	['=DDB(2400,300,10,1)'],
	['=DDB(2400,300,10,10)'],
	['=DDB(2400,300,10,2,1.5)'],
	['=DDB(2400,300,10,11)'],
	['=EFFECT(0.0525,4)'],
	['=EFFECT(0.1,0)'],
	['=NOMINAL(0.053543,4)'],
	['=NOMINAL(0.1,0)'],
	['=CUMIPMT(0.09/12,360,125000,13,24,0)'],
	['=CUMIPMT(0.09/12,360,125000,1,1,0)'],
	['=CUMIPMT(0.01,12,1000,1,3,1)'],
	['=CUMIPMT(0.01,12,1000,5,2,0)'],
	['=CUMPRINC(0.09/12,360,125000,13,24,0)'],
	['=CUMPRINC(0.01,12,1000,1,3,1)'],
	['=CUMPRINC(0.01,12,1000,1,13,0)'],
	['=RRI(96,10000,11000)'],
	['=RRI(0,1,2)'],
	['=PDURATION(0.025,2000,2200)'],
	['=PDURATION(0,1,2)'],
	['=MIRR(A1:A5,0.1,0.12)', D],
	['=MIRR(A1:A5,0.1,0.12)', G],
	['=MIRR(A1:A4,0.1,0.12)', N],
	// More stats
	['=VAR(A1:A5)', N],
	['=VAR(1)'],
	['=VAR.S(A1:A5)', M],
	['=VAR.S(2,4,4,4,5,5,7,9)'],
	['=VARP(A1:A5)', N],
	['=VARP(1)'],
	['=VAR.P(A1:A5)', M],
	['=VAR.P(2,4,4,4,5,5,7,9)'],
	['=STDEV.S(A1:A5)', N],
	['=STDEV.S(1)'],
	['=STDEVP(A1:A5)', N],
	['=STDEVP(A4)', M],
	['=STDEV.P(2,4,4,4,5,5,7,9)'],
	['=STDEV.P(1)'],
	['=MODE(5,3,5,3,3)'],
	['=MODE(5,3,5,3)'],
	['=MODE(A1:A5)', N],
	['=MODE.SNGL(1,2,2)'],
	['=MODE.SNGL(1,2,3)'],
	['=PERCENTILE(A1:A5,0.3)', N],
	['=PERCENTILE(A1:A5,1)', N],
	['=PERCENTILE(A1:A5,1.1)', N],
	['=PERCENTILE.INC(A1:A5,0.33)', N],
	['=PERCENTILE.INC(A4,0.5)', M],
	['=PERCENTILE.EXC(A1:A5,0.3)', N],
	['=PERCENTILE.EXC(A1:A5,0.01)', N],
	['=QUARTILE(A1:A5,1)', N],
	['=QUARTILE(A1:A5,0)', N],
	['=QUARTILE(A1:A5,5)', N],
	['=QUARTILE.INC(B1:B5,3)', T],
	['=QUARTILE.INC(B1:B5,-1)', T],
	['=QUARTILE.EXC(B1:B5,1)', T],
	['=QUARTILE.EXC(B1:B5,0)', T],
	['=PERCENTRANK(A1:A5,2)', N],
	['=PERCENTRANK(A1:A5,2.5)', N],
	['=PERCENTRANK(A1:A5,9)', N],
	['=PERCENTRANK.INC(A1:E1,2,4)', R],
	['=PERCENTRANK.INC(A1:E1,5,2)', R],
	['=PERCENTRANK.INC(A1:E1,0)', R],
	['=RANK.EQ(2,A1:E1)', R],
	['=RANK.EQ(6,A1:E1)', R],
	['=RANK.AVG(2,A1:E1)', R],
	['=RANK.AVG(2,A1:E1,1)', R],
	['=RANK.AVG(6,A1:E1)', R],
	['=CORREL(A1:A5,B1:B5)', Q],
	['=CORREL(A1:A3,B1:B3)', P],
	['=CORREL(A1:A3,B1:B2)', P],
	['=PEARSON(A1:A5,B1:B5)', Q],
	['=PEARSON(A1,B1)', Q],
	['=COVAR(A1:A5,B1:B5)', Q],
	['=COVAR(A1:A3,B1:B3)', P],
	['=COVARIANCE.P(A1:A5,B1:B5)', Q],
	['=COVARIANCE.P(A1:A3,B1:B2)', P],
	['=COVARIANCE.S(A1:A5,B1:B5)', Q],
	['=COVARIANCE.S(A1,B1)', Q],
	['=FORECAST(6,A1:A5,B1:B5)', Q],
	['=FORECAST(6,A1:A2,B1:B5)', Q],
	['=SLOPE(A1:A5,B1:B5)', Q],
	['=SLOPE(A1:A3,B1:B2)', P],
	['=INTERCEPT(A1:A5,B1:B5)', Q],
	['=INTERCEPT(A1,B1)', Q],
	['=RSQ(A1:A5,B1:B5)', Q],
	['=RSQ(A1:A3,B1:B2)', P],
	['=GEOMEAN(4,5,8,7,11)'],
	['=GEOMEAN(1,0)'],
	['=HARMEAN(4,5,8,7,11)'],
	['=HARMEAN(1,-1)'],
	['=TRIMMEAN(B1:B5,0.4)', T],
	['=TRIMMEAN(A1:E1,0.2)', R],
	['=TRIMMEAN(B1:B5,1)', T],
	['=AVEDEV(4,5,6,7,5,4,3)'],
	['=AVEDEV(A1:A5)', M],
	['=DEVSQ(4,5,8,7,11,4,3)'],
	['=DEVSQ(A1:A5)', M],
	['=AVERAGEA(A1:A5)', M],
	['=AVERAGEA(1,TRUE)'],
	['=MAXA(A1:A5)', M],
	['=MAXA(A2:A3)', M],
	['=MINA(A1:A3)', M],
	['=MINA(A4)', M],
	['=MAXIFS(B1:B5,C1:C5,"a")', T],
	['=MAXIFS(B1:B5,C1:C5,"z")', T],
	['=MINIFS(B1:B5,C1:C5,"b",B1:B5,">20")', T],
	['=MINIFS(B1:B4,C1:C5,"a")', T],
	['=SKEW(3,4,5,2,3,4,5,6,4,7)'],
	['=SKEW(1,2)'],
	['=KURT(3,4,5,2,3,4,5,6,4,7)'],
	['=KURT(1,2,3)'],
	['=STANDARDIZE(42,40,1.5)'],
	['=STANDARDIZE(42,40,0)'],
	['=NORMDIST(42,40,1.5,TRUE)'],
	['=NORMDIST(42,40,1.5,FALSE)'],
	['=NORMDIST(42,40,0,TRUE)'],
	['=NORM.DIST(1,0,1,TRUE)'],
	['=NORM.DIST(1,0,-1,TRUE)'],
	['=NORMSDIST(1.333333)'],
	['=NORMSDIST(0)'],
	['=NORM.S.DIST(1,TRUE)'],
	['=NORM.S.DIST(1,FALSE)'],
	['=NORMINV(0.908789,40,1.5)'],
	['=NORMINV(0,40,1.5)'],
	['=NORM.INV(0.5,3,2)'],
	['=NORM.INV(0.5,3,0)'],
	['=NORMSINV(0.9088)'],
	['=NORMSINV(1)'],
	['=NORM.S.INV(0.025)'],
	['=NORM.S.INV(0)'],
	['=CONFIDENCE(0.05,2.5,50)'],
	['=CONFIDENCE(0,2.5,50)'],
	['=CONFIDENCE.NORM(0.1,1,10)'],
	['=CONFIDENCE.NORM(0.1,1,0)'],
	// More dates
	['=DAYS(45356,45292)'],
	['=DAYS(45292,45356)'],
	['=DAYS("x",1)'],
	['=DAYS360(DATE(2024,1,30),DATE(2024,2,1))'],
	['=DAYS360(DATE(2024,1,31),DATE(2024,3,31))'],
	['=DAYS360(DATE(2024,1,15),DATE(2024,3,31))'],
	['=DAYS360(DATE(2024,1,15),DATE(2024,3,31),TRUE)'],
	['=DAYS360(DATE(2023,2,28),DATE(2023,3,31))'],
	['=ISOWEEKNUM(DATE(2012,3,9))'],
	['=ISOWEEKNUM(DATE(2021,1,3))'],
	['=ISOWEEKNUM(DATE(2024,12,30))'],
	['=WEEKNUM(DATE(2012,3,9))'],
	['=WEEKNUM(DATE(2012,3,9),2)'],
	['=WEEKNUM(DATE(2021,1,3),21)'],
	['=WEEKNUM(DATE(2024,1,1),17)'],
	['=WEEKNUM(DATE(2024,1,1),5)'],
	['=WORKDAY(DATE(2024,3,1),5)'],
	['=WORKDAY(DATE(2024,3,1),-10)'],
	['=WORKDAY(DATE(2024,3,1),5,DATE(2024,3,4))'],
	['=WORKDAY(DATE(2024,3,2),0)'],
	['=WORKDAY(DATE(2024,3,2),"x")'],
	['=SECOND(TIME(1,2,33))'],
	['=SECOND(0.5)'],
	['=SECOND("x")'],
	['=TIMEVALUE("13:30")'],
	['=TIMEVALUE("1:30 PM")'],
	['=TIMEVALUE("2024-03-05 06:00")'],
	['=TIMEVALUE("abc")'],
	['=YEARFRAC(DATE(2012,1,1),DATE(2012,7,30))'],
	['=YEARFRAC(DATE(2012,1,1),DATE(2012,7,30),1)'],
	['=YEARFRAC(DATE(2012,1,1),DATE(2012,7,30),2)'],
	['=YEARFRAC(DATE(2012,1,1),DATE(2012,7,30),3)'],
	['=YEARFRAC(DATE(2012,1,31),DATE(2012,7,31),4)'],
	['=YEARFRAC(DATE(2010,5,1),DATE(2014,9,1),1)'],
	['=YEARFRAC(DATE(2011,6,1),DATE(2012,5,1),1)'],
	['=YEARFRAC(DATE(2012,7,30),DATE(2012,1,1))'],
	['=YEARFRAC(DATE(2023,2,28),DATE(2024,2,29))'],
	['=YEARFRAC(1000,2000,5)'],
	// More text
	['=CHAR(65)'],
	['=CHAR(128)'],
	['=CHAR(233)'],
	['=CHAR(0)'],
	['=CHAR(256)'],
	['=CODE("A")'],
	['=CODE("€")'],
	['=CODE("é")'],
	['=CODE("")'],
	['=CLEAN("a"&CHAR(9)&"b"&CHAR(10))'],
	['=CLEAN("abc")'],
	['=T("x")'],
	['=T(5)'],
	['=T(1/0)'],
	['=T(A2)', M],
	['=FIXED(1234.567,1)'],
	['=FIXED(1234.567,-1)'],
	['=FIXED(-1234.567,1,TRUE)'],
	['=FIXED(44.332)'],
	['=FIXED(1.005,2)'],
	['=FIXED("x")'],
	['=DOLLAR(1234.567,2)'],
	['=DOLLAR(-1234.567)'],
	['=DOLLAR(99.888,0)'],
	['=DOLLAR("x")'],
	['=NUMBERVALUE("2.500,27",",",".")'],
	['=NUMBERVALUE("3.5%")'],
	['=NUMBERVALUE(" 1 234.5 ")'],
	['=NUMBERVALUE("")'],
	['=NUMBERVALUE("1.2.3")'],
	['=UNICHAR(66)'],
	['=UNICHAR(8364)'],
	['=UNICHAR(128512)'],
	['=UNICHAR(0)'],
	['=UNICODE("B")'],
	['=UNICODE("😀")'],
	['=UNICODE("")'],
	// More info
	['=N(7)'],
	['=N("x")'],
	['=N(A1)', M],
	['=N(A4)', M],
	['=N(1/0)'],
	['=ISERR(1/0)'],
	['=ISERR(NA())'],
	['=ISERR(1)'],
	['=ISEVEN(2)'],
	['=ISEVEN(2.5)'],
	['=ISEVEN(-1)'],
	['=ISEVEN("x")'],
	['=ISODD(3)'],
	['=ISODD(-1.5)'],
	['=ISODD(0)'],
	['=ISODD("x")'],
	['=ISLOGICAL(TRUE)'],
	['=ISLOGICAL(1)'],
	['=ISLOGICAL("TRUE")'],
	['=ISNONTEXT(1)'],
	['=ISNONTEXT(A4)', M],
	['=ISNONTEXT("a")'],
	['=ISFORMULA(A1)', N],
	['=ISFORMULA(B9)'],
	['=TYPE(1)'],
	['=TYPE("a")'],
	['=TYPE(TRUE)'],
	['=TYPE(1/0)'],
	['=TYPE({1,2})'],
	['=ERROR.TYPE(1/0)'],
	['=ERROR.TYPE(NA())'],
	['=ERROR.TYPE(SQRT("x"))'],
	['=ERROR.TYPE(1)']
]

// Inputs of the edge cases. CRIT: numbers, texts, numeric texts and a blank (A9); each row's amount is
// another power of 2, so a sum tells which rows matched. D1 is the empty criterion cell.
const CRIT = {
	A1: 0,
	A2: 2,
	A3: 3.5,
	A4: 'a',
	A5: 'apple',
	A6: '0',
	A7: '2',
	A8: '*',
	B1: 1,
	B2: 2,
	B3: 4,
	B4: 8,
	B5: 16,
	B6: 32,
	B7: 64,
	B8: 128,
	B9: 256
}
// Keys with a duplicate, sorted in A and unsorted in C, each with its results to the right
const COLS = {
	A1: 10,
	A2: 20,
	A3: 20,
	A4: 30,
	A5: 40,
	B1: 'a',
	B2: 'b',
	B3: 'c',
	B4: 'd',
	B5: 'e',
	C1: 30,
	C2: 10,
	C3: 50,
	C4: 20,
	C5: 10,
	D1: 1,
	D2: 2,
	D3: 3,
	D4: 4,
	D5: 5
}
// The same, lying down: A1:E2 sorted, A3:E4 unsorted
const ROWS = Object.fromEntries(
	Object.entries(COLS).map(([a1, v]) => ['ABCDE'[a1[1] - 1] + ('ABCD'.indexOf(a1[0]) + 1), v])
)

/** Every combination of the functions and the argument lists; `null` leaves the argument out */
function product(funcs, ...lists) {
	const args = lists.reduce((acc, l) => acc.flatMap((a) => l.map((v) => [...a, v])), [[]])
	return funcs
		.split(' ')
		.flatMap((f) => args.map((a) => `=${f}(${a.filter((v) => v !== null).join(',')})`))
}

const NUMS = [0.7, 1.2, 2.675, 1.005, -2.5, 0, '0.0000001', 123456789012345]
const POWS = [1000, 1000000000000000, 0.001, 8, 0, -1]
const CRITERIA = ['D1', '""', '"="', '"<>"', 0, '"0"', '">=2"', '"a*"', '"~*"', '"A"']
const KEYS = [5, 10, 20, 25, 30, 99]
const STARTS = [0, 1, 2.9, 6, 7, 9]
const COUNTS = [-1, 0, 2, 2.9, 99]

/** Edge cases: functions × inputs per family → [formulas, inputs] groups */
const EDGES = {
	rounding: [
		[product('ROUND ROUNDUP ROUNDDOWN TRUNC', NUMS, [0, 2, 2.9, -2, 9])],
		[product('MROUND CEILING FLOOR MOD QUOTIENT', NUMS, [0.1, 0.4, -2, 0])],
		[product('INT TRUNC EVEN ODD', NUMS)]
	],
	logs: [[product('LOG LOG10 LN EXP SQRT', POWS)], [product('LOG POWER', POWS, [2, 0, -1])]],
	criteria: [
		[
			[
				...product('COUNTIF COUNTIFS', ['A1:A9'], CRITERIA),
				...product('SUMIF AVERAGEIF', ['A1:A9'], CRITERIA, ['B1:B9']),
				...product('SUMIFS AVERAGEIFS MINIFS MAXIFS', ['B1:B9'], ['A1:A9'], CRITERIA)
			],
			CRIT
		]
	],
	lookup: [
		[
			[
				...product('VLOOKUP', KEYS, ['A1:B5', 'C1:D5'], [0, 2, 3], ['FALSE', 'TRUE']),
				...product('MATCH', KEYS, ['A1:A5', 'C1:C5'], [0, 1, -1]),
				...product('XLOOKUP', KEYS, ['A1:A5,B1:B5,"none"'], [0, -1, 1], [1, -1]),
				...product('XLOOKUP', KEYS, ['C1:C5,D1:D5,"none"'], [0, -1, 1], [1, -1]),
				// SUM, because index 0 is a whole row or column and nothing spills
				...[
					...product('INDEX', ['C1:D5'], [-1, 0, 5, 6], [0, 1, 2, 3]),
					...product('INDEX', ['C1:C5', 'C1:D1', 'C:C'], [0, 2, 3, 5, 6, 150]),
					...product('OFFSET', ['C1'], [-1, 0, 4, 5], [-3, 0, 1], [0, 1, -2])
				].map((f) => `=SUM(${f.slice(1)})`)
			],
			COLS
		],
		[
			[
				...product('HLOOKUP', KEYS, ['A1:E2', 'A3:E4'], [0, 2, 3], ['FALSE', 'TRUE']),
				...product('MATCH', KEYS, ['A3:E3'], [0, 1, -1])
			],
			ROWS
		]
	],
	text: [
		[
			[
				...product(
					'SUBSTITUTE',
					['"aaaa"', '"abcabc"'],
					['"aa"', '"a"', '"A"', '""'],
					['"b"'],
					[null, 0, 1, 2, 2.9, 9]
				),
				...product('REPLACE', ['"abcdef"'], STARTS, COUNTS, ['"X"']),
				...product('MID', ['"abcdef"'], STARTS, COUNTS),
				...product('LEFT RIGHT', ['"abcdef"'], [...COUNTS, 6]),
				...product(
					'FIND SEARCH',
					['""', '"a"', '"aa"', '"A"', '"?"'],
					['"abaaa"'],
					[null, 0, 1, 2.9, 5, 6, 7]
				),
				...product(
					'TEXT',
					[0, -1.5, 0.5, 2.675, 1234.5, '"abc"'],
					['"0"', '"0.00"', '"#,##0"', '"0%"', '"@"', '""', '"0.0;(0.0)"']
				),
				...product('VALUE', [
					'""',
					'" 12 "',
					'"-5"',
					'"(5)"',
					'"5-"',
					'"--5"',
					'"1,234.5"',
					'"$5"',
					'"1 2"',
					'".5"',
					'"5."',
					'"1e3"'
				]),
				...product('TRIM', ['""', '"   "', '"  a   b  "', 5, '"\u00a0a "'])
			]
		]
	]
}

// Excel's results for whole groups of edge cases (see `EXCEL`), from Microsoft's documentation unless
// noted otherwise
const UP = NUMS.filter((n) => n > 0)
const TABLES = ['A1:B5', 'C1:D5']
const LYING = ['A1:E2', 'A3:E4']
const BOTH = ['FALSE', 'TRUE']
const sum = (formulas) => formulas.map((f) => `=SUM(${f.slice(1)})`)
const excel = (value, ...groups) => {
	for (const f of groups.flat()) EXCEL[f] = value
}
excel(
	{ err: '#NUM!' },
	product('MROUND CEILING FLOOR', UP, [-2]), // different signs: MROUND, FLOOR; MS-OI29500 CEILING
	product('MROUND', [-2.5], [0.1, 0.4]),
	product('LOG', [0]), // LOG, LN, LOG10: Microsoft Q&A and tutorials, not the function pages
	product('LN LOG10', [-1]),
	product('LOG', [0, -1], [2, 0, -1]),
	['=POWER(0,0)'] // MS-OI29500 POWER
)
excel(
	{ err: '#DIV/0!' }, // not in Microsoft's documentation: as funcs.test.ts and `=QUOTIENT(5,0)` above
	product('QUOTIENT', NUMS, [0]),
	product(
		'FLOOR',
		NUMS.filter((n) => n !== 0),
		[0]
	)
)
excel(
	{ err: '#REF!' },
	product('VLOOKUP', KEYS, TABLES, [3], BOTH), // past the last column
	product('HLOOKUP', KEYS, LYING, [3], BOTH),
	// off the sheet
	sum(product('OFFSET', ['C1'], [-1], [-3, 0, 1], [0, 1, -2])),
	sum(product('OFFSET', ['C1'], [0, 4, 5], [-3], [0, 1, -2])),
	sum(product('OFFSET', ['C1'], [0], [0, 1], [-2]))
)
// A negative height reaches upwards (MS-OI29500 OFFSET)
excel(30, ['=SUM(OFFSET(C1,4,0,-2))'])
excel(9, ['=SUM(OFFSET(C1,4,1,-2))'])
excel(10, ['=SUM(OFFSET(C1,5,0,-2))'])
excel(5, ['=SUM(OFFSET(C1,5,1,-2))'])
// A numeric criterion also equals digits stored as text (Microsoft Q&A): A1 and A6
excel(2, product('COUNTIF COUNTIFS', ['A1:A9'], ['D1', 0]))
excel(33, product('SUMIF', ['A1:A9'], ['D1', 0], ['B1:B9']))
excel(33, product('SUMIFS', ['B1:B9'], ['A1:A9'], ['D1', 0]))
excel(16.5, product('AVERAGEIF', ['A1:A9'], ['D1', 0], ['B1:B9']))
excel(16.5, product('AVERAGEIFS', ['B1:B9'], ['A1:A9'], ['D1', 0]))
excel(32, product('MAXIFS', ['B1:B9'], ['A1:A9'], ['D1', 0]))
// An empty text is found at the start position (Microsoft's FIND reference for Visio)
excel(1, ['=FIND("","abaaa")', '=FIND("","abaaa",1)'])
excel(2, ['=FIND("","abaaa",2.9)'])
excel(5, ['=FIND("","abaaa",5)'])

/** Left out: LibreOffice and calcillo differ, and what Excel does is not documented */
const UNCLEAR = new Set([
	// binary fractions: users report that Excel's MOD does not round 3/0.2; QUOTIENT likewise
	...product('MOD QUOTIENT', [0.7, 1.2], [0.1]),
	...product('MOD QUOTIENT', [1.2], [0.4]),
	'=MOD(-2.5,0.1)',
	...product('MOD', [123456789012345], [0.1, 0.4]),
	'=MROUND(123456789012345,0.4)', // needs a 16th digit
	'=FLOOR(0,0)',
	...product('LOG', [1000, 1000000000000000, 0.001, 8], [0, -1]), // which error
	// approximate match on keys in the wrong order
	'=VLOOKUP(30,C1:D5,2,TRUE)',
	'=HLOOKUP(30,A3:E4,2,TRUE)',
	...product('MATCH', [10], ['A1:A5', 'C1:C5', 'A3:E3'], [-1]),
	...product('MATCH', [30], ['C1:C5', 'A3:E3'], [1]),
	...sum(product('INDEX', ['C1:D5'], [-1], [0, 1, 2, 3])), // #REF! or #VALUE!
	...sum(product('OFFSET', ['C1'], [0, 4, 5], [0, 1], [0])), // #REF! or #VALUE!
	...product('SEARCH', ['""'], ['"abaaa"'], [null, 1, 2.9, 5]),
	'=VALUE("5-")'
])

const seen = new Set(CASES.map(([f]) => f))
for (const [family, groups] of Object.entries(EDGES)) {
	const before = CASES.length
	for (const [formulas, inputs] of groups) {
		for (const f of formulas) {
			if (UNCLEAR.has(f)) continue
			if (seen.has(f)) {
				// EXCEL and KNOWN go by the text alone
				if (inputs) throw new Error(`${f} exists already, maybe with other inputs`)
				continue
			}
			seen.add(f)
			CASES.push([f, inputs])
		}
	}
	console.log(`${family}: ${CASES.length - before} edge cases`)
}
console.log(`${CASES.length} cases in all`)

// The registry is TypeScript with extensionless imports, so node cannot import it by itself
const bundle = await build({
	stdin: {
		contents:
			"export { FUNCS } from './src/engine/funcs/index'; export { XLFN } from './src/io/xlfn'",
		resolveDir: ROOT
	},
	bundle: true,
	write: false,
	format: 'esm',
	platform: 'node'
})
const { FUNCS, XLFN } = await import(
	`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`
)
const uses = {}
for (const [f] of CASES) {
	for (const name of new Set(f.match(/[A-Z][A-Z0-9.]*(?=\()/g)))
		uses[name] = (uses[name] ?? 0) + 1
}
const thin = Object.keys(FUNCS).filter((n) => FUNCS[n].scalarArgs?.length && !(uses[n] >= 3))
if (thin.length) console.log(`Scalar functions with fewer than three cases: ${thin.join(' ')}`)
if (process.argv.includes('--dry')) process.exit()

// The prefix that newer functions have in xlsx files (ERROR.TYPE is older)
const XLFN_RE = new RegExp(`(?<![\\w.])(${XLFN.replace(/\./g, '\\.').replace(/ /g, '|')})\\(`, 'g')
const toXlsx = (f) => f.slice(1).replace(XLFN_RE, '_xlfn.$1(')

/** exceljs cached result → fixture value (number | string | boolean | {err}) */
function fromCell(cell) {
	const r = cell.result // not `cell.value.result`: the value getter drops 0 and false
	if (r instanceof Date) return r.getTime() / 86_400_000 + 25_569
	if (r && typeof r === 'object' && 'error' in r) return { err: r.error }
	return r ?? ''
}

const tmp = mkdtempSync(join(tmpdir(), 'calcillo-fixtures-'))
try {
	const wb = new ExcelJS.Workbook()
	wb.calcProperties.fullCalcOnLoad = true
	CASES.forEach(([formula, inputs = {}], i) => {
		const ws = wb.addWorksheet(`c${i}`)
		for (const [a1, v] of Object.entries(inputs)) ws.getCell(a1).value = v
		ws.getCell('F10').value = { formula: toXlsx(formula) }
	})
	const src = join(tmp, 'cases.xlsx')
	const outDir = join(tmp, 'out')
	await wb.xlsx.writeFile(src)
	execFileSync(
		SOFFICE,
		[
			`-env:UserInstallation=${pathToFileURL(join(tmp, 'profile'))}`,
			'--headless',
			'--convert-to',
			'xlsx',
			'--outdir',
			outDir,
			src
		],
		{ stdio: 'inherit', env: { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' } }
	)
	const res = new ExcelJS.Workbook()
	await res.xlsx.readFile(join(outDir, 'cases.xlsx'))
	const unknown = []
	const fixtures = CASES.map(([formula, inputs = {}], i) => {
		const got = fromCell(res.getWorksheet(`c${i}`).getCell('F10'))
		const expected = formula in EXCEL ? EXCEL[formula] : got
		if (got.err === '#NAME?' && EXCEL[formula]?.err !== '#NAME?') unknown.push(formula)
		return KNOWN[formula]
			? { formula, inputs, expected, knownFailure: KNOWN[formula] }
			: { formula, inputs, expected }
	})
	if (unknown.length) throw new Error(`Unexpected #NAME?:\n${unknown.join('\n')}`)
	// Biome writes 1e30 where `JSON.stringify` writes 1e+30
	const json = JSON.stringify(fixtures, null, '\t').replace(/("expected": [-\d.]+e)\+/g, '$1')
	writeFileSync(OUT, `${json}\n`)
	console.log(`${fixtures.length} cases → ${OUT}`)
} finally {
	rmSync(tmp, { recursive: true, force: true })
}
