# 多品类购物 Agent：动态比较维度、商品标准与证据校验调研

记录日期：2026-11-29（北京时间）。任务范围：核实一手标准并给出设计建议；没有安装依赖、修改实现、抓取真实电商或验证当前商品价格。

## 1. 先把问题说清楚

多品类购物助手应当根据“用户买什么、用来做什么、已经取得哪些资料”生成比较维度。鼠标可以比较连接方式与供电；洗衣机应比较洗涤容量、尺寸与安装条件；衣服可能更关心尺码、材质和适用季节。把鼠标字段固定写进前端，会使其他品类只能硬塞进不适用的表格。

建议采用**稳定的数据结构，动态的维度内容**：所有品类共用商品卡片、比较表、证据展开和缺失状态；本轮的比较列由 `dimensions[]`（维度数组）描述。模型可以提出维度和映射建议，程序负责检查维度含义、资料来源、单位、测量条件与具体规格。数据不足时显示未知，而不是生成看起来完整的参数。

下面的标准能够帮助组织数据，但都不能自动证明商品事实，也不提供涵盖所有品类的完整属性知识库。它们更不能让现有来源工具立刻具备所有品类的采集能力。

## 2. 调研方法与来源版本

- **Schema.org（网页结构化数据词汇）**：直接网页访问超时后，读取其官方 GitHub 仓库固定提交 `b997b3eafe57ecf1ffafee06ab64287732668dcf` 中的 `data/releases/30.1/schemaorg-current-https.ttl`。该文件明确是 30.1 版本的词汇定义；下文固定链接均指向这份文件。[S1]
- **Google Merchant Center（商家商品数据平台）**：直接读取商品详情、变体分组、变体选项、商品分类与商家自定义分类的官方帮助页。帮助页会更新，本文记录的是本次读取内容，不将它们伪装成固定提交源码。[G1]–[G5]
- **Google Search Central（搜索官方文档）**：读取 `ProductGroup`（商品变体组）的支持范围，核对它与 Schema.org、Merchant 的区别。[G6]
- **JSON Schema（JSON 数据结构校验规范）**：读取官方对象属性与条件校验文档，核实动态属性和条件结构的表达能力。[J1][J2]

文中“标准事实”有对应引用；“建议”是面向本项目的设计判断，尚未实现。

## 3. Schema.org 实际提供了什么

### 3.1 `additionalProperty` 是扩展属性，不是让模型随意造字段

**标准事实：** `Product.additionalProperty` 表示商品没有匹配专用属性时的附加特征，值是 `PropertyValue`（属性与值组成的对象）。官方特别提醒：如果已经存在适用的 `width`（宽度）、`color`（颜色）、`gtin13`（商品条码）等专用属性，且可以填写，应优先使用专用属性；接收方通常不会把通用属性对当作完全等价替代。[S2][S3]

这给本项目两个启发：

1. 通用身份、价格、图片、来源等继续保留稳定字段；品类特有参数放入结构统一的属性列表。
2. “重量”“净重”“包装重量”不能仅因名字接近就合并。扩展列表提供存放位置，属性语义仍需由明确标识和证据说明。

`PropertyValue` 的重要字段如下：

| 字段 | 官方实际语义 | 对本项目的启发 |
| --- | --- | --- |
| `name` | 属性名称 | 给用户看的“洗涤容量”“连接方式”等中文标签 |
| `value` | 属性值；可为文字、数字、布尔值、结构化值或定性值 | 不必把所有值都压成字符串；同时保留页面原文 |
| `description` | 值的补充人类可读说明 | 展示原始说明或限制，不把它混进数值 |
| `propertyID` | 特征的标识，可以是标准前缀码、站内编号或描述该特征的 URL | 建立稳定维度 ID，别只靠中文标签做匹配 |
| `unitCode` | 使用 UN/CEFACT（联合国贸易便利化与电子业务标准）通用代码或 URL 表示单位；其他代码体系可带前缀 | 单位必须核对词汇体系，不让模型猜代码 |
| `unitText` | 单位文字；无法给出标准单位码时尤其有用 | 无法可靠映射时保留“克”“小时”等原文 |
| `minValue` / `maxValue` | 特征值的下界与上界 | 保留实际区间，不把“10–12 小时”改成精确 11 小时 |
| `valueReference` | 为原值补充信息的次级值，例如参考温度或测量类型 | 可以表达数值的语境，不能当作证据网页链接字段 |
| `measurementTechnique` / `measurementMethod` | 测量技术、方法；词汇主要面向测量与数据集，也允许出现在 `PropertyValue` 上 | 测量方法单独记录；不是把两件商品的数字一比就有结论 |

字段语义来自官方定义。[S3]–[S9]

**容易误用的地方：`valueReference` 里的 reference（参考）不是 citation（证据引用）。** 官方定义明确说的是原数值的补充条件，例如参考温度或测量类型。商品页面 URL、原文位置和采集时间应放入本项目自己定义的 `evidence` / `provenance`（证据／来源记录）结构中，不要把 `valueReference` 当成出处列表。[S7]

### 3.2 单位相同，不代表测量对象相同

以下是解释标准为何还需要语义校验的设计例子，不是本次采集的商品事实：

- 都写“kg”，洗衣机洗涤容量和整机净重仍是不同特征。
- 都写“小时”，笔记本本地视频续航、网页浏览续航、待机时间不能直接排序。
- 都写“GB”，内存与固态硬盘容量不能合并为一个“容量”维度。
- 都是重量，一只耳机、一对耳机、含充电盒、包装总重也不能混比。
- 电池 mAh（毫安时）是电荷量；Wh（瓦时）是能量。缺少电压等必要条件时，不应直接换算后排序。

建议比较前同时核对：**属性含义、具体规格、数值类型、单位、测量对象、方法与条件**。能换单位时使用成熟单位转换工具，并保留转换规则与原值；单位无法识别、维度不一致或必要条件不完整时，不进行数值排序。

## 4. Google 的扩展参数不是“类别—名称—值”

### 4.1 `product_detail` 的三个部分是“参数分组—属性名—属性值”

**标准事实：** Google Merchant 的 `product_detail`（商品详情扩展属性）用于技术规格或其他未被专用属性覆盖的细节，包含三个子属性：[G1]

| 官方字段 | 是否必填 | 正确含义 | 初学者例子 |
| --- | --- | --- | --- |
| `section_name` | 可选，但推荐 | 同一商品内的参数分组名称 | “显示”“连接”“供电” |
| `attribute_name` | 必填 | 这个参数叫什么 | “分辨率”“连接方式” |
| `attribute_value` | 必填 | 参数的值 | “432 × 240”“蓝牙” |

这里的 section（分组）**不是商品品类**。`Display:Resolution:432 x 240`（显示：分辨率：432 × 240）是官方示例；它没有说明商品属于相机、播放器还是别的品类。品类应由分类字段单独表达。[G1][G4]

本次读取的规范还写明：每条详情 1–150 个字符，最多重复 100 次；这些是向 Google 提交数据的限制，不必直接变成本项目内部数据库的同等上限。官方页的 Schema.org 对应属性标为 “No”，因此不能宣称 `product_detail` 与某一个 Schema.org 属性存在官方一对一映射。[G1]

### 4.2 Google 明确不让未知值默认变成否

官方要求包括：[G1]

- 只在值已经确认时提交属性名和值。例如食品是否素食，不能因为布尔字段默认值为 false（否）就提交“非素食”。
- 不把价格、促销、配送等已有专用属性的信息重复塞进 `product_detail`。
- 不把关键词、搜索词或宣传文案当成技术参数。
- 不同品类示例**不是全面或穷尽清单**，适用时可以增加其他属性。

因此可以借鉴它的通用属性对结构，但不能把它当作“自动知道各品类该比哪些字段”的完整属性库；也不能将没有解析到的参数默认为 false、0 或“不支持”。

## 5. 变体、商品家族与商家报价需要区分

### 5.1 Schema.org 的变体结构

**标准事实：** `ProductGroup`（商品变体组）表示只在明确维度上变化的一组商品，例如尺码、颜色、材质。商品组本身不是直接售卖的具体商品；它可以保存组内共享特征，各变体是具体 `Product`。[S10]

相关字段包括：

- `productGroupID`：商品组标识。
- `variesBy`：哪些维度区分变体。
- `hasVariant`：组包含的具体商品。
- `isVariantOf`：某商品属于哪个商品组或基础模型。
- `inProductGroupWithID`：该商品所属组的标识。

官方词汇允许 `variesBy` 使用属性名称、外部词汇 URI（唯一资源标识）等表达变体维度，30.1 的定义也允许 `PropertyValue` 描述可选值。[S11][S12]

### 5.2 Google Merchant 的分组约束

**标准事实：** `item_group_id`（变体组编号）用于同一产品不同颜色、尺码，或电子产品不同内存、屏幕、处理器等配置。每个变体应是单独商品，拥有各自唯一商品 ID，组内共享组 ID；相似但并非变体的产品不应仅因相似而分到同一组。页面价格、图片、库存、选项等应与具体变体相符。[G2]

本次读取的官方 `variant_option`（变体选项）页进一步提供通用 `name` / `value`（名称／值）对子属性，允许表达服装之外的配置差异：[G3]

- 组内每个变体应提交相同的选项名称集合。
- 每个变体的选项值组合必须能唯一地区分它。
- 选项值要与落地页相符。
- 标准颜色、尺码等属性仍有自己的用途，不应因使用通用选项而忽略它们。

例如一台电脑的 `16GB / 512GB / 黑色` 与 `32GB / 1TB / 黑色` 是不同配置。不能取前一项价格，配上后一项内存，生成一张看起来性价比更高的卡片。

### 5.3 三套范围不能混为一谈

Schema.org 是通用词汇；Google Merchant 是商家数据提交规范；Google Search 的富媒体搜索结果只支持其中一部分。**词汇允许表达，不等于 Google 的某个展示功能会使用全部字段。**

本次读取的 Google Search `ProductGroup.variesBy` 支持列表只列出 `color`、`size`、`suggestedAge`、`suggestedGender`、`material`、`pattern` 六项；它不能用来证明 Search 当前支持任意电子参数变体。Merchant 的 `variant_option` 则给出了更一般的名称和值结构。[G3][G6]

对本项目的建议是采用内部明确的变体模型，不为追求某个平台展示功能而误删实际配置差异；需要导出标准时，再由各标准的适配层处理对应子集。

### 5.4 本项目建议的三层身份

这是新增设计建议，不是已经存在的接口：

| 层次 | 表示什么 | 比较时的用途 |
| --- | --- | --- |
| 商品家族／变体组 | 同一型号家族及其变体维度 | 展示可选配置；共享确有证据支持的组内信息 |
| 具体变体 | 已选择或已核实的配置组合 | 绑定容量、尺寸、颜色等具体参数 |
| 商家报价 | 某平台、某店铺、某链接、某变体、某时刻的报价 | 绑定显示价格、时间、价格类型和条件 |

跨店商品不能只因 SKU（商品编号）数值相同就合并；有变体选项不等于已经确认选中了哪个变体。当前工具并未逐规格核验价格和库存，因此变体不清时应保留 `variantScope=unknown`（规格范围未知），不能生成“所选配置确定售价”的结论。

## 6. 商品分类能帮选模板，不能替代属性库

**标准事实：** `google_product_category`（Google 商品分类）使用官方分类 ID 或完整路径；`product_type`（商家自定义商品类型）允许商家自己的分类路径。官方分类是从大类到细类的树，建议尽量选择最符合商品主要功能的细分类。[G4][G5]

本次还实际读取了官方文本分类表，文件头为 `Google_Product_Taxonomy_Version: 2021-09-21`；其中例如：[G7]

| 分类 ID | 官方分类路径 |
| --- | --- |
| 267 | Electronics > Communications > Telephony > Mobile Phones（电子产品 > 通信 > 电话 > 手机） |
| 328 | Electronics > Computers > Laptops（电子产品 > 电脑 > 笔记本电脑） |
| 2549 | Home & Garden > Household Appliances > Laundry Appliances > Washing Machines（家居园艺 > 家用电器 > 洗衣电器 > 洗衣机） |
| 736 | Home & Garden > Kitchen & Dining > Kitchen Appliances > Coffee Makers & Espresso Machines（家居园艺 > 厨房餐饮 > 厨房电器 > 咖啡机） |

本次访问日期不代表下载文件在当天更新。分类 ID 和中文翻译也不要自行当作页面所售商品的认证结论。

这份表的内容是“编号 + 类别路径”，没有为每个叶子节点附完整参数、单位、别名、测量条件和偏好规则。因此可以用分类层级找到“洗衣机模板”，不能声称下载了分类表就有一套全品类比较知识库。

建议模板按大类逐步细化：通用商品 → 家电 → 洗衣机。类目不确定时只使用共同适用的通用维度，并向用户澄清决定比较范围的问题。模板版本、来源与适用范围都需记录；新类目尚未验证时不能自动宣传支持稳定取数。

## 7. 动态维度应怎样生成

以下是适合本项目的流程建议：

1. **理解用户需求。** 提取品类、用途、预算、必须条件和偏好。例如同为电脑，“通勤轻便”和“固定位置剪视频”关注维度不同。
2. **确认比较范围。** 先确认是同品类替代品、同型号不同配置，还是跨品类解决同一需求。跨品类时可比较预算、安装空间、兼容性等共同目标，专用性能各自展示，不强行混排。
3. **读取可用来源与实际证据。** 当前工具返回什么、字段覆盖如何，与“理论上应该有”分开。
4. **生成维度候选。** 取用户明确要求、已验证品类模板、真实参数中能影响决策的项目；模型可以建议补充维度，但不能同时替商品填入猜测值。
5. **校验维度。** 给每项稳定 ID、中文名称、值类型、单位、适用范围、比较规则和证据要求；不同含义的同名参数保持分开。
6. **映射每件商品资料。** 原文先保存，再映射到规范字段。标题、参数表、官网和商家说法冲突时保留多份证据。
7. **建立逐格状态。** 未读到、明确不适用、冲突与已取得分别展示；是否可比单独判断。
8. **做硬条件与比较。** 只有确认满足硬条件的候选进入确认合格集合；数量大未必更好，比较方向取决于需求与属性含义。
9. **生成界面。** 共用表格与类型化单元格渲染器；关键维度在前、次要参数折叠；用户可调整关注维度。
10. **检查推荐解释。** 每句事实引用对应商品、变体、字段和采集时间；单位不兼容、条件不一致时不生成高低结论。

维度可以在新证据出现后更新，但同一任务中应为维度方案保存版本。用户切换品类时重新生成方案，不能把“鼠标连接方式”偷偷继续当作所有商品的固定主字段。

## 8. 建议的数据结构：固定外壳，动态内容

### 8.1 维度描述与商品值分开

下面是拟新增结构的简化示意。示例只说明设计，不是实际商品记录，也不是直接复制 Schema.org 或 Google 的提交格式。

```json
{
  "comparisonPlanVersion": 1,
  "category": {
    "localId": "washing_machine",
    "label": "洗衣机",
    "taxonomy": {
      "system": "google_product_category",
      "id": "2549",
      "version": "2021-09-21"
    }
  },
  "dimensions": [
    {
      "id": "washing.rated_load",
      "label": "额定洗涤容量",
      "section": "洗涤能力",
      "valueType": "number",
      "unitText": "kg",
      "applicability": "洗衣机的额定洗涤容量，不含烘干容量",
      "comparisonRule": "meet_user_threshold",
      "measurementContextRequired": true,
      "origin": "reviewed_category_template"
    }
  ],
  "cells": [
    {
      "candidateKey": "illustrative-candidate",
      "dimensionId": "washing.rated_load",
      "observationState": "not_observed",
      "normalizedValue": null,
      "comparisonState": "unknown",
      "comparisonReason": "未取得该具体规格的额定洗涤容量",
      "evidenceIds": []
    }
  ]
}
```

`origin`（维度来源）说明维度从哪里来，不是商品事实证据。用户要求“至少 10kg”可以让系统创建容量维度，却不能证明任何候选容量就是 10kg。

### 8.2 每条商品事实应独立保存

| 建议字段 | 意义 | 为什么需要 |
| --- | --- | --- |
| `dimensionId` | 稳定属性标识 | 名称改成中文简称时仍能匹配同一属性 |
| `rawName` / `rawValue` | 来源中的原始参数名和值 | 可以回看，避免规范化后丢失原文 |
| `normalizedValue` / `valueType` | 校验后的规范值及类型 | 数字、区间、集合、布尔和文本有不同处理方式 |
| `unitCode` / `unitText` | 已核实的标准单位码及原文单位 | 允许保留无法映射的单位，不猜代码 |
| `measurementContext` | 测量对象、条件、方法、标准版本 | 相同数字仍可能不可比 |
| `variantScope` | 事实适用的已核实配置或未知范围 | 防止配置 A 的价配上配置 B 的参数 |
| `observationState` | 已取得、未取得、不适用、冲突 | 缺失不等于否，冲突不等于随意选一份 |
| `comparisonState` / `comparisonReason` | 可比、不可比或未知及原因 | 取到值与能进行公平比较是两回事 |
| `evidenceIds` | 指向原始证据 | 主张必须能回查 |
| `normalizationRuleVersion` | 使用哪一版映射和换算规则 | 映射修正后可重算，原数据仍保留 |

证据对象至少保存 `sourceUrl`（来源地址）、`sourceRole`（商家／制造商等角色）、`collectedAt`（采集时间）、原文、字段路径或定位说明、采集方式、数据模式。已有 `fieldSources` 和详情 JSON 可以作为基础，不必为了增加比较层重写取数层。

“商家页面写了这个数值”是已观察到的页面主张，不等于独立实验已经证实该物理性能。来源角色和证据等级需要对用户可见。

## 9. 缺失、不适用、冲突与不可比必须拆开

以下状态名称是本项目建议，不能写成 Schema.org 或 Google 已经提供的同名标准。

| 状态 | 正确意思 | 界面表达 | 不允许的处理 |
| --- | --- | --- | --- |
| `observed` | 取得了来源中明确的值 | “蓝牙”，附来源 | 自动等同为全面实测认证 |
| `not_observed` | 没有取得这个值 | “未取得资料” | 填 0、false、“不支持” |
| `not_applicable` | 已确认该维度不适用此产品 | “不适用”，说明原因 | 仅因页面没写就判不适用 |
| `conflicting` | 同一语义下有互相冲突的值 | “信息冲突”，展开各方原文 | 默默选择更有利的一个或求平均 |
| `not_comparable` | 已有值，但不能按当前规则公平比较 | “测量条件不同”等原因 | 强行算谁更好 |

建议 `observationState`（观察状态）和 `comparisonState`（可比状态）分别保存。例如两个来源都明确写了续航，但测量场景不同：资料可以是已取得，可比性仍不成立。

明确的 false 是一个有证据的布尔值；null 表示目前没有规范值。二者不能互换。Google 对食品“非素食不能来自默认 false”的例子，直接支持这一原则。[G1]

## 10. JSON Schema 能约束结构，不能自动解决商品语义

**标准事实：** JSON Schema 支持 `properties`（固定属性）、`patternProperties`（按属性名模式校验）、`additionalProperties`（未列明属性的规则），也支持 `if/then/else`（条件分支）按某些内容应用不同子结构。`properties` 里出现字段本身并不代表必填，必填字段要单独使用 `required`。[J1][J2]

所以动态维度并不意味着只能接收任意 JSON。建议用一个固定结构约束 `dimensions[]`、`cells[]`、`evidence[]`，由数组里的数据决定显示哪些维度；用枚举限制值类型和状态，用程序核对维度引用。必要时按品类增加经过版本化的子模式。

**需要区分两个名字很像的东西：** Schema.org 的 `additionalProperty` 是商品的“附加属性”；JSON Schema 的 `additionalProperties` 是“如何校验对象中未声明的字段”。它们不是同一项功能。

即使 JSON Schema 校验通过，也仍可能出现以下语义错误：

- `dimensionId` 拼写合法，但它指向“内存”，值却来自“硬盘”。
- 数值类型正确，但 1kg 被错误映射为 1g。
- URL 是有效字符串，网页却没有这句原文。
- 变体结构完整，却混用了不同配置的价格与参数。
- 续航都为数字，却来自不同场景和不同实验条件。
- 把用户希望的参数写成商品已经具备的参数。

因此需要在结构校验之外执行商品语义与证据校验。若具体模型只支持 JSON Schema 的一部分，还需核对其官方接口支持范围；不能因为通用规范允许某个关键词，就宣称所用模型接口也支持。

## 11. 建议的自动校验清单

这些是后续实现要求，不是本轮已经通过的测试：

1. **维度身份：** 标签可以变化，稳定 ID 和定义不能随意变化；同义词映射要有规则版本。
2. **证据存在：** 每个已观察值引用的证据真实存在，商品、店铺、配置和采集记录一致。
3. **语义映射：** 原始字段确实支持此维度，不从标题中的宣传词直接生成实测属性。
4. **类型与单位：** 数字、区间、枚举和集合分别处理；换算仅在语义与单位维度匹配时发生。
5. **测量条件：** 必需条件缺失则标未知；不同测量场景不进行无条件高低排名。
6. **变体约束：** 配置未确定时，不能用家族起价验证具体配置预算。
7. **状态一致：** 未取得值不得带伪造规范值；冲突保存全部证据；不适用有明确依据。
8. **硬条件三值：** 满足、违反、未知分开；未知不当作满足。
9. **解释回查：** 推荐理由只使用本轮实际字段；不以“数字更大”直接推出更适合。
10. **界面复用：** 新维度用已有类型化组件展示；不执行模型返回的任意 HTML（网页标记）、脚本或组件代码。
11. **能力声明：** 可以展示新类目参数，不等于当前来源适配器已对该类目稳定验证。

最小验收样例应包含鼠标、洗衣机、服装三种差异明显的品类，以及同名不同义、单位换算、变体不明、测量条件不同、缺失、不适用和冲突场景。洗衣机和服装没有真实采集资料时，可以用明确标识的受控测试样例验证结构与界面；它们不能充当真实来源成功证据。

## 12. 对当前项目的落地顺序建议

1. 保留现有通用商品字段与 `specifications: [{name,value}]`（原始参数列表），先新增比较层的数据契约，不重做采集器。
2. 新增维度方案、事实映射、证据索引和可比性判断；用现有鼠标真实历史样例先验证证据链。
3. 前端读取维度数组生成比较行／列；通用信息与品类参数分区；重要但缺失的字段明确展示，次要参数可折叠。
4. 增加第二、第三品类的受控测试资料，验证不修改鼠标专用组件也能表达容量、尺寸、尺码、材质等字段。
5. 需要真实支持新类目时，再按现有接手规范实测来源页面、修正适配器和能力清单。不能跳过这一步就宣传“全品类可用”。

## 13. 一手来源索引

### Schema.org 固定提交与版本 30.1

- **[S1]** [官方仓库 30.1 完整词汇文件](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl)。
- **[S2]** [`additionalProperty` 的定义与专用属性提醒](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L8818-L8828)。
- **[S3]** [`PropertyValue` 定义](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L4228-L4233)；[`propertyID` 定义](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L16578-L16588)。
- **[S4]** [`value` 的允许类型](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L19043-L19057)。
- **[S5]** [`unitCode` 与 `unitText`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L18864-L18884)。
- **[S6]** [`QuantitativeValue` 是点值或区间](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L4300-L4304)。
- **[S7]** [`valueReference` 是为原值补充信息的次级值](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L19095-L19109)。
- **[S8]** [`measurementMethod`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L14742-L14756)；[`measurementTechnique`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L20367-L20394)。
- **[S9]** [`minValue`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L14915-L14925)；[`maxValue`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L14670-L14680)。
- **[S10]** [`ProductGroup` 是明确维度变化的商品组及共享模板](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L4159-L4167)。
- **[S11]** [`variesBy` 语义和类型](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L19137-L19146)。
- **[S12]** [`hasVariant`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L20187-L20194)；[`isVariantOf`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L20294-L20307)；[`productGroupID`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L16450-L16456)；[`inProductGroupWithID`](https://github.com/schemaorg/schemaorg/blob/b997b3eafe57ecf1ffafee06ab64287732668dcf/data/releases/30.1/schemaorg-current-https.ttl#L13305-L13312)。

### Google 官方规范

- **[G1]** [Product detail：子属性、格式、品类示例及确认值要求](https://support.google.com/merchants/answer/9218260?hl=en)。
- **[G2]** [Item group ID：变体身份、分组和落地页要求](https://support.google.com/merchants/answer/6324507?hl=en)。
- **[G3]** [Variant option：名称／值对、组内维度与唯一组合](https://support.google.com/merchants/answer/17085214?hl=en)。
- **[G4]** [Google product category：官方分类、ID 与完整路径](https://support.google.com/merchants/answer/6324436?hl=en)。
- **[G5]** [Product type：商家自定义分类层级](https://support.google.com/merchants/answer/6324406?hl=en)。
- **[G6]** [Google Search 商品变体结构化数据：技术指南与当前支持字段](https://developers.google.com/search/docs/appearance/structured-data/product-variants)。
- **[G7]** [Google 官方商品分类文本，下载时文件头版本为 2021-09-21](https://www.google.com/basepages/producttype/taxonomy-with-ids.en-US.txt)。

### JSON Schema 官方文档

- **[J1]** [对象属性、动态名称、额外字段、必填项](https://json-schema.org/understanding-json-schema/reference/object)。
- **[J2]** [条件结构校验](https://json-schema.org/understanding-json-schema/reference/conditionals)。
