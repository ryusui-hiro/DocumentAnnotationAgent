// Synthetic fixture for testing the viewer. These are not equipment ratings.
export const servo = [
  `time_ms,current_mA,angle_deg,target_deg
0,120,0.0,0
20,180,0.0,30
40,520,4.0,30
60,610,11.0,30
80,640,19.0,30
100,560,26.0,30
120,430,30.5,30
140,320,31.0,30
160,240,30.4,30
180,190,30.0,30
200,170,30.0,30
220,165,30.0,30
240,160,30.0,30
260,160,30.0,30
280,160,30.0,30
300,160,30.0,30
320,160,30.0,30
340,160,30.0,30`,
  `time_ms,current_mA,angle_deg,target_deg
0,120,0.0,0
20,190,0.0,30
40,540,3.5,30
60,920,9.0,30
80,660,17.0,30
100,800,25.0,30
120,450,31.5,30
140,390,33.0,30
160,410,32.0,30
180,300,30.8,30
200,810,29.6,30
280,850,28.0,30
300,830,28.8,30
320,400,29.7,30
340,180,30.0,30`,
];
// Lopes & Camarinha-Matos (1998), Robot Execution Failures, UCI Machine Learning Repository.
// https://doi.org/10.24432/C5M89N · CC BY 4.0 https://creativecommons.org/licenses/by/4.0/
// First normal and first collision example from lp1.data. Added headings and 1-based
// sample indices. Measurements unchanged. Source does not specify physical units.
export const uciCredit =
  'Lopes & Camarinha-Matos (1998) · Robot Execution Failures · UCI · https://doi.org/10.24432/C5M89N · lp1.data #1, #19 · + CSV headers/sample index · CC BY 4.0 https://creativecommons.org/licenses/by/4.0/';
export const grasp = [
  `sample,Fx,Fy,Fz,Tx,Ty,Tz
1,-1,-1,63,-3,-1,0
2,0,0,62,-3,-1,0
3,-1,-1,61,-3,0,0
4,-1,-1,63,-2,-1,0
5,-1,-1,63,-3,-1,0
6,-1,-1,63,-3,-1,0
7,-1,-1,63,-3,0,0
8,-1,-1,63,-3,-1,0
9,-1,-1,63,-3,-1,0
10,-1,-1,61,-3,0,0
11,-1,-1,61,-3,0,0
12,-1,-1,64,-3,-1,0
13,-1,-1,64,-3,-1,0
14,-1,-1,60,-3,0,0
15,-1,0,64,-2,-1,0`,
  `sample,Fx,Fy,Fz,Tx,Ty,Tz
1,24,53,79,-200,109,2
2,69,14,48,-40,100,0
3,15,-14,55,24,11,2
4,-9,-20,62,19,-16,2
5,11,-8,53,6,13,0
6,10,2,66,-6,13,0
7,-8,4,68,-10,-8,1
8,-12,5,58,-10,-18,1
9,1,6,59,-11,1,0
10,3,3,64,-9,4,0
11,-2,1,71,-6,-3,0
12,2,1,59,-6,3,0
13,1,2,63,-7,-1,0
14,-3,-1,61,-4,-5,-1
15,-3,-2,64,-3,-5,-1`,
];
