# 坐标、矩阵与关键帧（⚙️ 硬事实）

这一章都是 API 行为，算错就会错位。公式可直接复制。

## 1. 坐标系

- 世界坐标：`x` 向右、`y` **向下**为正，角度**顺时针**为正（度）。
- 导出 Spine 时导出器自动翻转 Y 轴与角度，**不要自己取反**。

## 2. `layers_add` 的世界原点

`layers_add` 把世界原点 `(0,0)` 放在**画布底边中点** `(canvasWidth/2, canvasHeight)`。图层左上角 `(left, top)`、尺寸 `(w, h)` 时，图片中心的世界坐标：

```js
const OX = canvasWidth / 2, OY = canvasHeight;   // OY 是画布高，不是“地面线”
const worldX = left + w / 2 - OX;
const worldY = top  + h / 2 - OY;
```

建骨骼时关节像素 `(cx, cy)` 也要用**同一个原点**换算：`(cx - OX, cy - OY)`。原点不一致是“骨架整体偏离图片”的头号原因。

## 3. 零偏移挂骨：`layers_add` → `bone_create` → `slot_update`

1. `layers_add` 先把所有图层挂在 `root` 上，图片精确落在画布位置。
2. 父在前、子在后依次 `bone_create`（父骨骼必须已存在）。
3. `slot_update { slot, bone, zIndex? }` 改挂到目标骨骼：内部会把显示对象的局部变换反算到新父骨骼，**画面上纹丝不动**。

这条顺序免去了手算贴图局部偏移；你也可以用 `image_add` 直接给相对骨骼的 `x/y`，只要自己算对。

## 4. 骨骼局部变换

骨骼从局部 `(0,0)` 沿 `+x` 画到 `(length,0)`。由起点 `(cx,cy)`、终点 `(tx,ty)`（画布像素）和父骨骼世界矩阵 `P` 求局部变换：

```js
const RAD = Math.PI / 180, DEG = 180 / Math.PI;
const matFrom = (x, y, deg) => { const r = deg * RAD; return [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), x, y]; };
const mulMat = (A, B) => [
  A[0]*B[0] + A[2]*B[1], A[1]*B[0] + A[3]*B[1],
  A[0]*B[2] + A[2]*B[3], A[1]*B[2] + A[3]*B[3],
  A[0]*B[4] + A[2]*B[5] + A[4], A[1]*B[4] + A[3]*B[5] + A[5],
];
const invMat = (M) => { const det = M[0]*M[3] - M[1]*M[2];
  const a = M[3]/det, b = -M[1]/det, c = -M[2]/det, d = M[0]/det;
  return [a, b, c, d, -(a*M[4] + c*M[5]), -(b*M[4] + d*M[5])]; };

function boneLocal(from, to, parentWorld, OX, OY) {
  const wx = from[0] - OX, wy = from[1] - OY, ex = to[0] - OX, ey = to[1] - OY;
  const worldDeg = Math.atan2(ey - wy, ex - wx) * DEG;
  const W = matFrom(wx, wy, worldDeg);
  const L = mulMat(invMat(parentWorld), W);
  const deg = Math.atan2(L[1], L[0]) * DEG;
  return { length: Math.round(Math.hypot(ex - wx, ey - wy)), world: W, worldDeg,
           transform: { x: +L[4].toFixed(2), y: +L[5].toFixed(2), skX: +deg.toFixed(2), skY: +deg.toFixed(2) } };
}
// root 的世界矩阵是单位阵 matFrom(0, 0, 0)
```

把关节表 `J` 与父子表放在脚本里循环调用 `bone_create { name, parent, length, transform }` 即可；`bone_create` 也接受顶层 `x, y, rotation`。

## 5. 关键帧是“相对绑定姿态的增量”

- `bone_key` / `bone_keys` 的 `rotate / x / y / scaleX / scaleY` 叠加在 setup 姿态上；setup 姿态本身就是全 0。
- `x, y` 在**父骨骼局部坐标系**里。挂在 `root`（或 0° 骨骼）下的骨骼，`x/y` 增量就等于世界像素位移 —— 需要整体平移的部件（重心、车架、地面接触点）放这类骨骼下最省心。
- 已知某帧骨骼 B 的目标世界角 `worldB` 与父骨骼 P 的世界角 `worldP`：

```js
const rotateKey = (worldB - bindWorldB) - (worldP - bindWorldP);
```

## 6. 连续旋转（车轮、齿轮、螺旋桨）

旋转时间轴在相邻两帧之间走**最短路径**（差值归一化到 ±180°）：

- 只打 `0` 与 `360` 两帧 → 差值为 0，不转。
- 步长恰好 180° → 方向不确定，会抖或反转。
- 做法：相邻关键帧步长 **< 180°**（如每 2 帧 30°~45°）。
- 子部件要随父公转但保持朝向（踏板）：子骨骼打相反的 `rotate`。

## 7. 解析双骨 IK（烘焙到关键帧）

手握把手、脚踩踏板/地面时，用余弦定理逐帧求上下段世界角，再按第 5 节公式转成 `rotate` 写入，末端零漂移；也可以用 `ik_set` 建运行时 IK 约束（导出 Spine 为 ik 约束）。

```js
function solve2BoneIK(rx, ry, tx, ty, L1, L2, bend = 1) {
  const dx = tx - rx, dy = ty - ry;
  const d = Math.max(Math.abs(L1 - L2) + 0.01, Math.min(L1 + L2 - 0.01, Math.hypot(dx, dy)));
  const cosA = Math.max(-1, Math.min(1, (L1*L1 + d*d - L2*L2) / (2 * L1 * d)));
  const a1 = Math.atan2(dy, dx) + bend * Math.acos(cosA);
  const mx = rx + L1 * Math.cos(a1), my = ry + L1 * Math.sin(a1);
  return { upperWorldDeg: a1 * 180 / Math.PI, lowerWorldDeg: Math.atan2(ty - my, tx - mx) * 180 / Math.PI, midX: mx, midY: my };
}
```

`L1/L2` 用建骨时关节间的实际距离；setup 帧的目标点取绑定姿态的关节坐标，这样第 0 帧算出的增量恰好为 0。
