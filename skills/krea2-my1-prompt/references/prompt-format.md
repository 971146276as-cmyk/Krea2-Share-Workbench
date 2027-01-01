# my1 提示词的中英文写法

## 1. 一段提示词不是一串标签

先定叙事核心、景别、镜头和人物在画面中的位置，再组织服装、动作、环境、光影、人设。推荐独立分行，便于工作台的文字换装、角色替换与样片保存。场景 150–250 字可作起点，不硬凑字数。复杂题材可补足真实细节；简单近景可更短。

| 层 | 写什么 | 可编辑边界 |
| --- | --- | --- |
| 构图 | 9:16 或 16:9；机位、镜头、人物占比、实际可见边界 | 换人或服装时保持 |
| 服装 | 颜色、面料、剪裁、鞋袜、通用配件 | 独立一行，可被服装卡替换 |
| 动作 | 身体朝向、眼神落点、手与对象的接触、抓拍瞬间 | 除非用户要求，不随换人改变 |
| 场景 | 前、中、后景的具体空间、主体与道具的位置 | 保留样片场景 |
| 光影 | 光源方向、色温、反射光、轮廓光与焦点 | 区别题材但保留 my1 风格 |
| 画风 | 固定 my1 白垩光长句 | 同画风任务保持 |
| 人设 | 当前人物的可见眼睛、发色、发型、皮肤与专属饰物 | 从角色卡或自由角色替换 |

**样片正文不要包含固定角色姓名、专属发饰、全身三视图背景或与镜头冲突的人设动作。** 文本换装模式的服装行应是第二行（有需要时以实际样片编辑器为准），前置“身穿”“穿着”“身着”或英文 “She wears …”。构图中不出现脚时，不要强制鞋底出现；不要在服装行中夹带动作或人设。

完整提示词示意：

```text
[画幅、机位、景别、人物位置、可见边界]
身穿 [服装结构、配色、面料、可见鞋袜及通用配件]。
[身体朝向、动作、眼神落点、道具如何被握住]
[前景、中景与远景的空间关系，光源或天气]
[光影材质描述，可用英文]
[固定 my1 画风段，仅一次]
[当前角色身份；自由角色使用自己的描述]
```

## 2. 混写分工

中文写“画面发生什么”：例如“9:16 竖幅，画面从头顶至腰胯，人物在左侧三分之一处；鼻尖与肩线朝右，近手轻扶窗沿，视线停在窗外的风铃”。不要用相互矛盾的英文镜头。英文写人物、衣料与质感，例如：

```text
She wears an ivory high-neck cotton blouse under a moss-green velvet pinafore, with fine antique-brass buttons and softly folded sleeves.
Warm reflected light from the wooden counter colors her cheeks and fingertips, while cool window light rims her hair and sleeves. Fine watercolor-like transitions keep the facial features and fabric seams clearly defined.
```

两种语言表达同一个画面，**不要整句机械翻译重复**。有多个严格空间或动作约束时可完全中文；混写长稿通常有利于表达细微材质和光色，短稿用于探索。语言效果受具体种子与模型影响，不承诺某种语言总是更优。

## 3. 可复制的竖屏样片：雨后花店（新示例）

以下是样片卡正文，未绑定任何角色。选角色后由工作台追加身份和风格段：

```text
9:16 竖幅，从店门内侧略低的旁观机位拍摄，人物位于左侧中近景，头顶至腰胯入画，右侧保留橱窗和街景纵深。
身穿奶油白高领衬衫、鼠尾草绿色柔软针织背心和深棕色长裙。
她侧身整理一束刚插好的白色洋桔梗，近手轻拢花茎、远手扶住透明玻璃瓶，目光自然落在花瓣上，动作停在半途。
右侧橱窗外是雨后湿润的青石街道与暖黄路灯，前景几片深绿枝叶轻轻框住画角，木质桌面从左下方延伸至花瓶。
Cool rain-filtered window light outlines individual hair strands and sleeve folds. Warm amber reflections from the wooden table softly illuminate the cheeks and fingertips; delicate translucent brushwork, rich but quiet color harmony.
```

如果直接粘贴为完整生成词而不是样片，追加固定 my1 画风段及角色卡身份（只追加一次）。

## 4. 可复制的横屏样片：海堤观帆（新示例）

```text
16:9 横幅，镜头在堤岸内侧略落后于人物，人物置于画面右侧三分之一处，由头顶至腰部入画，左侧海面一直延伸到天际。
She wears a pale ivory high-neck wool coat with a slate-blue silk scarf and subtly embroidered cuffs.
她身体与肩线均朝左侧海面转去，只露出清楚的一线侧脸，视线落在海平线下方那艘远帆，近手轻搭石堤的平整栏沿。
海面占据整个左半幅，右侧石堤以斜线向远处延伸，暖光从远方云隙洒到水面，几只海鸟只是远景的小色点。
Soft amber sunlight rims her hair, while cool blue light reflected by the ocean shapes the shadow side of her coat. The image remains clear at the face and hand, with atmospheric chalky watercolor transitions in the distant sea.
```

竖转横需重新设计两侧空间、前后层次和主体占比；单纯更换“9:16”字样不可靠。

## 5. 换人、自由角色与换装

示例：选择雨后花店样片 + 麦麦，然后换糖糖。只置换末尾角色身份；不改变花束、手部关系、构图、场景、光影与当前样片种子。若选择自由角色，可用“一位成年年轻女性，小巧柔和的鹅蛋脸，黑色齐腰直发，清澈深棕眼眸，单枚浅蓝发夹”来代替角色卡身份。

换装示例：只把第 2 行替换为“身穿丁香紫与象牙白拼接的维多利亚复古高领长袖洋装，细密蕾丝、柔软丝缎与层叠荷叶边。”同时删掉旧衣会冲突的鞋袜或配饰。专属发饰属于身份，不根据服装卡替换。样片的花束、手、视线不变。

服装卡只描述服装本身；如果另做展示图，可以使用直立成年模特、统一棚景、头顶至鞋底全身照，但该展示词不要当通用服装词直接套给所有样片。
