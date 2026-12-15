import { useEffect, useRef, useState } from 'react';

/**
 * 系统使用帮助（#/help）。
 * 面向所有登录用户（权限放行见 App.tsx），内容只覆盖已落地功能：
 * 认证/首页/主数据/动作标准库/分解工作台/分析/对比/改善任务/产线平衡规划/AI 自动分解/AI 建议/浪费识别/设置/权限中心。
 * 只说明当前应用已落地的用户功能与稳定口径，不写未实现设想或单次任务报告。
 */

interface Section {
  id: string;
  title: string;
  sub?: { id: string; title: string }[];
}

const SECTIONS: Section[] = [
  { id: 'intro', title: '一、系统简介' },
  { id: 'start', title: '二、快速上手（六步）' },
  { id: 'concepts', title: '三、核心概念', sub: [
    { id: 'motion', title: '动素三分法' },
    { id: 'va-rule', title: '增值判定与改判' },
    { id: 'benefit', title: '收益公式' },
    { id: 'version', title: '版本与复测' },
    { id: 'dual', title: '双来源线隔离' },
    { id: 'cmc', title: 'CMC 只读铁律' },
    { id: 'ai-rule', title: 'AI 三铁律' },
  ] },
  { id: 'modules', title: '四、功能模块操作指引', sub: [
    { id: 'dashboard', title: '综合看板 / 产线总览' },
    { id: 'master', title: '主数据' },
    { id: 'standard', title: '动作标准库' },
    { id: 'workbench', title: '分解工作台' },
    { id: 'analysis', title: '分析结果' },
    { id: 'line-balance-plan', title: '产线平衡规划' },
    { id: 'compare', title: '改善对比' },
    { id: 'improvements', title: '改善任务' },
    { id: 'ai-segment', title: 'AI 自动分解' },
    { id: 'ai-suggest', title: 'AI 改善建议' },
    { id: 'ai-waste', title: '浪费识别' },
    { id: 'settings', title: '设置中心' },
    { id: 'feedback', title: '问题反馈' },
    { id: 'rbac', title: '用户与权限中心' },
  ] },
  { id: 'roles', title: '五、权限与角色' },
  { id: 'faq', title: '六、常见问题' },
  { id: 'appendix', title: '七、附录', sub: [
    { id: 'glossary', title: '术语表' },
    { id: 'shortcuts', title: '工作台快捷键速查' },
  ] },
];

export default function HelpPage() {
  const [active, setActive] = useState('intro');
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const roots = Array.from(document.querySelectorAll<HTMLElement>('.help-section'));
    if (roots.length === 0) return;
    const obs = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: '-10% 0px -70% 0px', threshold: 0 },
    );
    roots.forEach((r) => obs.observe(r));
    return () => obs.disconnect();
  }, []);

  const go = (id: string) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="container">
      <div className="page-head">
        <h1>系统使用帮助</h1>
        <span className="sub">IE 改善效率平台 · 面向一线 IE / 产线管理者与系统管理员的操作指引与概念说明</span>
      </div>

      <div className="help-doc">
        <nav className="help-toc no-print" aria-label="帮助目录">
          <h4>目录</h4>
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className={active === s.id ? 'active' : ''} onClick={(e) => { e.preventDefault(); go(s.id); }}>
              {s.title}
            </a>
          ))}
        </nav>

        <div className="help-main" ref={containerRef}>
          {/* ============ 一、系统简介 ============ */}
          <section id="intro" className="help-section">
            <h2>一、系统简介</h2>
            <p>
              IE 改善效率平台是一套面向工业工程（IE）场景的<strong>作业视频分解与改善分析工具</strong>。
              它把一线工位作业录像拆解为动素（动作要素）级别，自动统计增值（VA）/ 必要非增值（RNVA）/ 非增值（NVA）占比、
              线平衡率与瓶颈，并基于规则与 AI 给出改善建议、估算可节省工时。
            </p>
            <div className="help-callout">
              <span className="t">产品主线：人拆 AI 校</span>
              人负责看视频、做动作分解；AI 与规则引擎负责校验、归类、诊断与建议。AI 不替代人做判断，
              所有 AI 产出默认「待审」，确认后才进入改善闭环。
            </div>
            <p>典型使用闭环：</p>
            <ol>
              <li><strong>建任务</strong>：在「我的工作台」新建改善任务，选择活动产线并纳入本轮工位。</li>
              <li><strong>测现状</strong>：从任务进入「分解工作台」，对照视频逐段打点，记录每个动作要素。</li>
              <li><strong>出方案</strong>：在「分析结果」查看指标；从任务详情打开「规划方案」进行作业分配与产线平衡，再按需生成 AI 改善建议 / 浪费识别并进入任务跟踪。</li>
            </ol>
          </section>

          {/* ============ 二、快速上手 ============ */}
          <section id="start" className="help-section">
            <h2>二、快速上手（六步）</h2>
            <div className="help-card-grid">
              <div className="help-card">
                <h4>1 · 登录</h4>
                <p>使用管理员分配的账号登录。初始口令 <code>123456</code>，<strong>首次登录会被要求强制改密</strong>。</p>
              </div>
              <div className="help-card">
                <h4>2 · 进首页</h4>
                <p>登录后按权限自动进入「综合看板」或「产线总览」。顶部导航跨页常驻，可随时切换。</p>
              </div>
              <div className="help-card">
                <h4>3 · 建工位</h4>
                <p>在「产线总览」点「+ 新建工位」，按 工厂 → 产线 → 项目 → 工位 四段式创建。</p>
              </div>
              <div className="help-card">
                <h4>4 · 建任务</h4>
                <p>进入「我的工作台」新建改善任务，选择本轮活动产线和需要纳入的工位。</p>
              </div>
              <div className="help-card">
                <h4>5 · 分解</h4>
                <p>打开工位 →「分解工作台」，载入作业视频，逐段打点记录动作要素并提交。</p>
              </div>
              <div className="help-card">
                <h4>6 · 分析与规划</h4>
                <p>查看分析指标；从任务详情打开规划方案分配作业、查看 WCT，再按需生成 AI 建议 / 浪费识别并跟踪落地。</p>
              </div>
            </div>
            <div className="help-callout">
              工作台内按 <span className="help-kbd">?</span> 可随时打开<strong>快捷键帮助浮层</strong>，本页是覆盖全系统的使用帮助。
            </div>
          </section>

          {/* ============ 三、核心概念 ============ */}
          <section id="concepts" className="help-section">
            <h2>三、核心概念</h2>

            <h3 id="motion">3.1 动素三分法</h3>
            <p>系统把动作要素按价值属性分为三类，这是所有分析与改善建议的基础口径：</p>
            <table className="help-table">
              <thead><tr><th>类别</th><th>含义</th><th>改善方向</th><th>典型动作</th></tr></thead>
              <tbody>
                <tr><td><span className="help-tag" style={{ color: 'var(--teal)' }}>VA</span> 增值</td><td>直接改变产品形态/功能、客户愿付费的动作</td><td>保留、优化路径</td><td>装配、使用、检查、粘贴、涂</td></tr>
                <tr><td><span className="help-tag" style={{ color: 'var(--amber)' }}>RNVA</span> 必要非增值</td><td>Required Non-Value Added，当前工艺下必需（检查、必要移物、人机配合等待）</td><td>压缩、合并、重排，<strong>不能直接删</strong></td><td>寻找、选择、思考、预置、目检、按、压、移物</td></tr>
                <tr><td><span className="help-tag" style={{ color: 'var(--red)' }}>NVA</span> 非增值</td><td>纯浪费</td><td>优先直接消除</td><td>持住、延迟、等待、走动、寻找</td></tr>
              </tbody>
            </table>
            <p>系统中颜色约定：VA 青色、RNVA 琥珀色、NVA 红色；比例与节拍（CT）、总工时（TT）共同构成线平衡分析。</p>

            <h3 id="va-rule">3.2 增值判定与改判</h3>
            <p>
              每个动作类型的 VA / RNVA / NVA 归属由<strong>规则表（va_rules）</strong>统一决定（可在「动作标准库」配置并发布版本）。
              若该类型未直接命中规则，系统按经典动素默认归类（如「其他」默认归 RNVA）。
            </p>
            <div className="help-callout warn">
              <span className="t">改判需留痕</span>
              在分解工作台把某要素从原归类改判为另一类时，必须填写结构化理由，格式为
              <code> [VA改判|原:x|新:y|理由:z|人:w|日期] </code>。
              未附理由的改判会被后端拦截（V1 校验），以保证判定可追溯。
            </div>

            <h3 id="benefit">3.3 收益公式</h3>
            <p>改善对比中的货币收益只在任务级产线场景计算，工位对比只展示 CT、时间构成与要素差异：</p>
            <div className="help-callout">
              年节省工时 =（改善前全线瓶颈 CT − 改善后全线瓶颈 CT）× CBCO 年度 Volume ÷ 3600
              <br />
              年化收益 = 年节省工时 × 工厂小时费率
            </div>
            <p>
              Volume 取当前改善任务项目在 CMC <code>cbco_records</code> 中 <code>Year</code> 为下一自然年的 <code>Volume</code>；
              项目号优先取任务快照，快照为空或为占位值时取该任务产线的项目号；小时费率按产线关联的 CMC 工厂读取。
              缺少项目号、年度 Volume 或 CMC 不可用时无法计算年节省工时；缺少工厂关联或有效费率时仍显示可算出的年节省工时，但不计算金额并提示，不使用其他项目或默认值。
              瓶颈变化时按改善前后各自的全线最大 CT 比较；CT 增加时保留负节省工时与负收益。
            </p>
            <p>单工位 AI 建议、Suggestions 与改善 Case 只展示单件节省秒数，不推算年节省工时或年化金额；避免缺少全线瓶颈和年度 Volume 时生成误导性收益。</p>

            <h3 id="version">3.4 版本与复测</h3>
            <p>
              工位的分解数据用<strong>版本号</strong>管理，版本号代表「复测代数」。每次复测会让版本 +1 并<strong>封存旧版</strong>（旧版只读）；
              新录入只能写入当前最新版本（写守卫 <code>bol_version = station.version</code>）。
            </p>
            <ul>
              <li>封存版不可再编辑，保证历史对比可靠。</li>
              <li>空版本会被后端以 400 拦截，防止版本无限堆积。</li>
              <li>「改善对比」可在任意两个版本之间做差异比对。</li>
            </ul>

            <h3 id="dual">3.5 双来源线隔离</h3>
            <p>
              系统区分<strong>手工分解</strong>与<strong>AI 自动分解</strong>两条数据线，边界严格隔离：
            </p>
            <table className="help-table">
              <thead><tr><th>来源标识</th><th>含义</th><th>适用场景</th></tr></thead>
              <tbody>
                <tr><td><code>manual</code></td><td>人工在工作台录入</td><td>一线 IE 手拆</td></tr>
                <tr><td><code>ai_assisted</code></td><td>AI 自动分解产出</td><td>AI 自动分解页生成</td></tr>
                <tr><td><code>mixed</code></td><td>全量（手工 + AI）</td><td>AI 建议的全量视图；默认按当前版本的实际来源线展示</td></tr>
              </tbody>
            </table>
            <p>
              AI 自动分解写入时，会先封存当前手工版本、再开新版本独占写入 AI 要素，手工数据不会被动覆盖；
              手工提交也不会被静默翻转为 AI 来源。
            </p>

            <h3 id="cmc">3.6 CMC 只读铁律</h3>
            <p>
              公司的工厂 / 产线 / 项目 / 产线-工位分配关系以<strong>产能系统（CMC）为唯一数据源</strong>。
              本平台对 CMC 库<strong>全程只读（SELECT-only），绝不回写</strong>；本平台只维护分析用的工位与要素。
              若 CMC 不可达，系统会明确提示「宁缺勿错」，不会伪造主数据。
            </p>

            <h3 id="ai-rule">3.7 AI 三铁律</h3>
            <ul>
              <li><strong>永远待审</strong>：AI 改善建议与浪费识别结果默认「待审」，人工确认后才进入改善任务。</li>
              <li><strong>LLM 禁产数字</strong>：定量结论（节省工时、优先级、等级）一律由规则引擎计算，大模型只负责文案/分类。</li>
              <li><strong>模拟值不回写 ST</strong>：AI 推演的模拟值不会写回正式标准工时（ST）。</li>
            </ul>
          </section>

          {/* ============ 四、功能模块 ============ */}
          <section id="modules" className="help-section">
            <h2>四、功能模块操作指引</h2>

            <h3 id="dashboard">4.1 综合看板 / 产线总览（首页）</h3>
            <ul>
              <li><strong>综合看板（#/dashboard）</strong>：跨公司 / 跨工艺 / 跨产品的聚合视图，含 KPI、五维分布与产线横评表（按平衡率升序）。
                仅含聚合指标，不含工位要素明细；顶部五维筛选（大区 / 公司 / 工艺 / 产品 / 项目）联动全页。</li>
              <li><strong>我的工作台（#/my-workbench）</strong>：以改善任务为入口，按负责人 / 参与者查看任务、待办和分析进度；打开任务详情后再选择任务内工位。</li>
              <li><strong>产线总览（#/stations）</strong>：维护工位主数据；按「我的工位 / 共享给我 / 全部工位」查看（全部仅管理员可见），卡片支持编辑、删除和共享。此处不直接进入分析。</li>
            </ul>

            <h3 id="master">4.2 主数据（#/master）</h3>
            <p>查看工厂 / 产线 / 项目等主数据。数据来源于 CMC（只读），用于新建工位时选择归属。本平台不在此维护主数据。</p>

            <h3 id="standard">4.3 动作标准库（#/standard）</h3>
            <p>维护动作标准（motion_standard）与增值判定规则（va_rules）。修改规则后需<strong>发布（publish）</strong>才会升版本号（rv）并生效；
              未发布的改动静默不生效。可查看规则历史版本。</p>

            <h3 id="workbench">4.4 分解工作台（#/workbench/:id?task_id=:taskId）</h3>
            <p>从改善任务详情中的任务工位进入核心作业面；必须保留任务上下文，任务详情是常规进入分解分析的入口。页头「← 任务」可返回任务详情。载入工位作业视频，逐段打点记录动作要素。工作台默认熟练模式，快捷键与工具箱保持原样；需要步骤提示时，可点页头「新手辅助」开启。新手辅助只提示当前建议步骤，不锁定或隐藏其他操作，选择保存在当前浏览器。常用操作：</p>
            <ul>
              <li>载入视频：支持主流格式；如浏览器不能原生解码会自动转码后播放。</li>
              <li>打点分解：用播放头定位起止点，新增要素并填写类型 / 对象 / 描述；人员动作再选择手别。</li>
              <li>宽放率默认 2%；可在批量评定中自定义并应用到未评定/全部要素，也可逐要素调整。自定义值仅作用于当前评定，不作为跨会话的全局参数保存；已存在要素的宽放率不会因默认值调整而自动改写。</li>
              <li>自定义动作：类型选择“其他”后填写动作词；也可在类型搜索框直接输入未收录动词（如蘸、撕、丢弃）。系统按“动词 + 对象 + 位置 + 距离”组织描述，统计类型仍为“其他”、VA 默认 RNVA；请按实际作业确认分类，距离可选填。</li>
              <li>连续生成：新增动作要素默认接续上一要素止点；交付栏“新要素默认时长”只决定新动作要素初始长度（秒），不代表循环时长，生成后可在时间线上调整。</li>
              <li>复用循环后的时间调整：拖动 / 微调止点、用播放头设止点，或在右侧输入「止点 / 时长」改变动作长度时，当前动作起点固定；当前止点之后同循环人员轨道中的后续动作会按时长变化量整体波纹后移 / 前移，并保留各自时长和原有间隔。止点前已开始的并行动作、周期作业及其他循环不受影响。不会自动延长循环止点；空间不足时调整会受限，需先调整循环止点。纯设备工位只显示设备轨道，可拖动片段左右边缘调整设备起止，也可在右侧时间字段编辑。选中动作后新增或删除会波纹移动同循环后续作业动作；纯设备模式同样移动后续设备动作，仍不会自动延长循环止点。</li>
              <li>快捷键 I / O：人员动作选中后，用播放头设起止点；纯设备模式下，设备时间块获得键盘焦点后可直接按 I / O 修改该块起止，不必依赖右侧检查器焦点或另行选中。逗号/句点微调起点，方括号微调止点（Shift 为 10 帧）；方向键逐帧定位，K 播放/暂停，J/L 按住穿梭，Shift+Space 播放/暂停当前聚焦的设备片段。普通 Space 在时间块上仍用于选择；输入框聚焦时快捷键仍让位于文本输入。</li>
              <li>对象智能预填：依上一动作 → 本动作映射预填对象，需确认的会给琥珀提示。</li>
              <li>复用动作：顶栏「复用动作要素」用于整组套用上一版本 / 同线工位；选中动作后可在右侧点「顺序复用下一项」快速套用并自动轮转，或点「挑选」搜索本工位全部动作后选择。复用会替换当前要素的类型、描述和手别。</li>
              <li>多循环视频：「作业循环划分与产量」面板默认收起。一段完整重复作业算一个循环，不等于一件产品：播放头定位到第 1 次作业起点后标记；到下一次相同起点再点，会自动结束上一循环并开始下一循环；最后一段默认到视频结尾，可手动修正。每行“合格件数”填写该循环实际产出的合格件数（例如一循环做出 2 件就填 2）；“纳入实测”表示是否参与实测 CT/CV。在目标循环行的“复用本视频循环”下拉框选择来源循环，可复制整组动作，再检查并修改差异。标题中的“已划分”是时间段数量，“纳入实测”是统计样本循环数。未逐段标记时，交付栏“未标记循环样本数”才用于旧版统计，默认 3。已有循环时可点“重新标注”；确认后清除旧循环分段和关联、保留动作草稿，重新标记后按时间范围自动关联。循环设置列表按最新循环置顶、循环 1 在底部；仅显示顺序倒置，不改变编号和时间线顺序。</li>
              <li>工作台暂存：编辑后约 800ms 自动保存到当前浏览器，也可点底部「保存草稿」立即保存；草稿按任务、工位、作业段和版本隔离，旧版本不会被新版本覆盖。底部「草稿备份」可下载/导入 JSON（含动作、循环和样本参数），恢复仅允许匹配的任务、工位、作业段和版本；重要内容请定期下载并妥善保存。草稿不会写入服务器，点击「提交分解」才正式提交；换浏览器/设备或清除站点数据仍可能丢失。CSV 适合表格分析，不含完整恢复元数据。</li>
              <li>左右手：同手要素不可重叠、双手并行合法；同手相邻要素间隙超过 0.5 秒会提示，可按实际情况补记“等待”，不要求两只手都连续录满。</li>
              <li>设备与等待：人机联合默认按人员动作录入，不要求每个人员动作都有设备运行；人员动作选好手别后，再勾选「设备同时运行」，设备内容默认沿用最近一次设备作业，起止默认复制本动作且可调整。独立设备作业在动作要素中选择「机器自动」；设备主体直接记录设备内容和起止。纯人工锁定人员且不录设备区间；纯设备只显示设备轨道，不显示手别，设备片段可拖动左右边缘调整起止或在右侧输入时间；键盘可在时间块获得焦点后按 I/O 设起止、用逗号/句点/方括号逐帧微调，方向键定位，K 播放/暂停，J/L 穿梭，Shift+Space 播放/暂停聚焦片段，普通 Space 仍用于选择片段。纯设备模式不录评比/宽放或人员周期作业。等待动作的设备内容只在「设备动作」字段录一次，勾选并行设备后在手别下方维护起止；没有新内容时沿用最近一次设备作业。独立设备动作不占 OP 人工负荷；人员附属设备区间仅用于并行分析，不计入人员 CT。等待时人员状态默认「可离岗」；若实际必须守候，请改选「必须守候」。</li>
              <li>循环产量：每个循环填写实际合格件数；纳入实测统计的循环必须大于 0。循环面板和交付栏显示有效循环数、活动规则要求数与剩余数量；仅纳入实测且合格件数大于 0 的循环计入有效样本。当前版本活动规则至少要求 3 个有效循环，CV 仍展示但不额外提高门槛；若管理员发布了不同规则，以界面读取的活动规则为准。实测 CT =（纳入循环总时长 − 异常动作时间区间并集）÷ 合格总产量；重叠动作区间只扣一次。CV 按每循环调整后时长 ÷ 该循环合格件数计算，样本数按循环数。</li>
              <li>循环动作分析：有模板时，以首个正常且纳入统计循环所选模板作为基准动作集；无模板时，正常循环覆盖率达到 2/3 的动作作为基准。人员标准 CT 按每个动作的有效观测工时 ÷ 该动作有效样本循环的合格产量计算后求和；纯设备 CT 按设备区间并集除以合格产量归一，并按设备要素的 VA/RNVA/NVA 分类权重分摊，类别合计等于 CT。旧的未标记 NVA 机器动作按旧录入校验造成的默认 RNVA 兼容；明确改判类别保留。人机联合工位的设备时间只作辅助分析，不进入 CT；缺失循环不按 0 秒摊薄，并显示样本覆盖信息。</li>
              <li>动作异常值：同一动作至少 5 个有效循环样本后，按每件观测时长使用 |modified Z-score| &gt; 3.5 识别潜在异常值；MAD 为 0 时回退 Tukey 1.5×IQR。异常样本只从工时统计中排除，原始观察保留；小于 5 个样本不自动剔除。</li>
              <li>周期作业：在底部「交付参数」同一行点「周期作业」按钮，在弹窗内按工位独立录入单次时长和频次，不绑定观察循环；按件计频时单件分摊 = 单次ST ÷ 件数，按循环计频时 = 单次ST ÷（循环数 × 纳入统计正常/变体循环的平均合格件数/循环）。提交前若未录入周期作业会出现可继续的提醒，不阻止提交。</li>
              <li>异常循环：改为异常 / 未完成时会自动移出统计；如确认重新纳入，只影响实测 CT/CV 与 CV 样本，不参与标准 CT。异常记录仍保留。</li>
              <li>样本门槛：规则由管理员维护；有规则读取权限时，工作台按当前规则显示达标/不足和 CV 波动。无读取权限或规则读取失败时，会明确提示门槛需由提交校验确认，不会用默认值代替；样本不足时，任务负责人或系统管理员可填写理由覆盖。</li>
              <li>VA 改判：选中要素改归类须填理由（见 3.2）。</li>
              <li>提交 / 复测：提交写入当前版本；复测会封存旧版并开新版。</li>
              <li>一键清空草稿：仅清本地未提交草稿，已提交版本不受影响。</li>
              <li>CSV 导入 / 导出：导出包含逐循环动作样本、单件标准工时及周期作业类别/频次；周期作业单次时间不混入循环。旧版 T 列及之后的循环边界、状态、模板和样本覆盖元数据不导出；不要求先提交。</li>
            </ul>
            <p>完整快捷键见<a href="#shortcuts" onClick={(e) => { e.preventDefault(); go('shortcuts'); }}>附录 · 工作台快捷键速查</a>；工作台内按 <span className="help-kbd">?</span> 也可查看。</p>

            <h3 id="analysis">4.5 分析结果（#/analysis/:id）</h3>
            <ul>
              <li>即时指标：要素数、CT、TT、VA 占比、异常项；循环分析展示异常动作扣时、自动剔除样本及模板动作覆盖率。</li>
              <li>山积图（Yamazumi）、动作能量图、双手图：可视化各工位 / 双手负荷与节拍分布。</li>
              <li>动作分析明细：按 seq 列出 作业内容 / 分类 / 浪费类型 / 改善方向（与 Excel 动作分析表同构）。</li>
              <li>瓶颈与平衡率：识别产线瓶颈工位，给出平衡率。</li>
            </ul>

            <h3 id="line-balance-plan">4.6 产线平衡规划（#/line-balance-plan/:taskId）</h3>
            <ul>
              <li><strong>入口与工作区</strong>：从任务详情点击「打开规划方案」。页面分为「作业分配」和「工位与平衡」两个工作区；人员 WCT 甘特图已嵌入作业分配，不再有独立的排程明细页。</li>
              <li><strong>工位作业模式</strong>：在任务详情的工位卡片按当前锁定的 BOL 版本选择模式，再点击「应用」；工作台会显示生效模式并锁定不适用的主体/设备控件。纯人工与人机联合按人员作业/等待计算工位 CT；联合工位的设备 Machine 时间保留用于并行分析但不计 CT。纯设备工位以设备单件运行时间作为 CT，不计 OP 人工负荷。新修订未选为分析依据时显示「当前版本未配置」，先确认该版本再设置模式。切换模式不会自动改写或删除历史要素；有不兼容记录时服务器拒绝切换/提交，请先检查模式，必要时临时切到人机联合修正主体后再切回目标模式。</li>
              <li><strong>来源与循环</strong>：规划作业按每个独立作业段的标准循环聚合；同一作业的重复观察循环不会把作业数和工时累加多遍。若任务工位或动作分解已更新，可用「复制此方案」生成基于任务最新快照的新草稿，旧方案仍保留原快照。</li>
              <li><strong>分配与时间轴</strong>：人员作业可分配给 OP；纯设备工位显示“设备 · 不分配 OP”，不参与人员勾选、批量指派或 OP 顺序。Code 和 Station 表头的筛选按钮支持多选，只过滤当前表格显示，不修改方案数据；WCT 按秒/件显示；Work 为亮蓝色、Machine 为绿色、Walk / Wait 为鲜红色。</li>
              <li><strong>Machine time</strong>：纯设备主体按单循环动作要素显示为 Machine 规划项，多循环设备时长按合格产量归一。纯人工/人机联合工位的 CT 只由人工动作与等待构成；其设备 Machine 时间仍显示在 WCT 供并行分析。纯设备工位 CT 由 Machine 规划项构成。Work / Walk / Wait 为人员标准工时；Machine 为设备实测时长，不含人员评比/宽放，也不进入 OP 人工负荷。旧草稿中的纯设备 OP 绑定会在详情中按工位模式归一为“无 OP”，无需改数据库结构。</li>
              <li><strong>移除与顺序调整</strong>：移除作业必须填写原因；保存方案时与动作快照一并写入审计记录，可按动作、工位、原因或操作人查询。保存前可撤销；有待保存的移除时不能切换或删除方案。右侧“行操作”可展开拆分、删除及高级设置；高级设置支持同一 OP 内前移/后移，具有相同顺序号的并行作业作为整体移动，重算预览会同步更新负荷与工位 CT。</li>
              <li><strong>工位与平衡图</strong>：按 Yamazumi / Operator Balance Chart 形式比较各 OP 负荷与工位 CT；人员柱按 Work / Machine / Walk / Wait 堆叠，工位 CT 与自主 Machine 分列且共用秒轴。图中以刻度和网格读数、瓶颈线与 Takt 线作对照；红色斜纹表示补偿至瓶颈的平衡损失，不等于 Wait 实际工时；下方表格列出精确时间。</li>
              <li><strong>保存与审批</strong>：编辑后先保存草稿，通过校验后可送交任务负责人审批；负责人可发布或退回修改。仅草稿可删除；已送审 / 已发布方案不能删除，已有后续副本引用的方案也会受到保护。</li>
            </ul>

            <h3 id="compare">4.7 改善对比（#/diff/:id/:vA/:vB）</h3>
            <p>选择同一工位的任意两个版本做差异比对：按 LCS 配对要素，标注新增 / 删除 / 修改 / 不变，汇总 CT 变化，并生成 ECN 说明话术，可导出 CSV。</p>
            <h4>任务产线改善对比（#/task-compare/:taskId）</h4>
            <p>任务级场景以各工位锁定版本为改善前；改善后默认选每个工位最新可用复测版本，没有复测的工位沿用基线。若工位未发生改善，可在版本选择器中切回“沿用基线”。纯设备工位的 CT 与 VA/RNVA/NVA 分类会按版本要素一起比较；年化收益仍只由全线瓶颈 CT 变化决定，因此非瓶颈工位改善会显示在工位行和总作业内容中，但不一定改变年化收益。</p>

            <h3 id="improvements">4.8 改善任务（#/improvements）</h3>
            <p>跨公司聚合所有已确认的改善项，三态流转（待实施 / 已实施 / 已忽略），支持 CSV 导出。只有人工确认后的 AI 建议 / 浪费识别项才会出现在这里。</p>

            <h3 id="ai-segment">4.9 AI 自动分解（#/ai-segment/:id）</h3>
            <p>与分解工作台并列的独立页面，用浏览器端模型（手部关键点 / 运动能量）对视频做<strong>切分候选</strong>，由人确认采纳：</p>
            <ul>
              <li><strong>检测器</strong>：默认「运动能量」，可选「手部关键点」（手套低对比场景建议用运动能量）。</li>
              <li><strong>候选表</strong>：列出候选止点、手别、推断类型与描述骨架；可勾选、改手别 / 类型 / 描述。</li>
              <li><strong>HOI 对象</strong>：在工位标定「操作区」与「功能区子区」后，候选可自动推断对象（如「拿取[对象于：料盒]」）。</li>
              <li><strong>SOP 对齐</strong>：维护标准作业步骤词表，候选命中步骤时自动命名，并提示漏步 / 重复。</li>
              <li><strong>运动分类阈值</strong>：可在「设置 → 动作标准」中编辑并发布；分析结果会标明使用的规则版本或内置默认值。规则缺失、无效或不可读时使用默认值并明确提示。</li>
              <li><strong>写入</strong>：采纳后封存当前手工版本、开新版独占写入 AI 要素（来源 <code>ai_assisted</code>），不会污染手工数据。</li>
            </ul>
            <div className="help-callout warn">
              <span className="t">注意</span>
              AI 自动分解只产出「候选」，需人工逐条确认；候选不直接进正式分解，未确认的不会被提交。
            </div>

            <h3 id="ai-suggest">4.10 AI 改善建议（#/ai-suggestions/:id）</h3>
            <ul>
              <li><strong>AI 配置（#/ai-config）</strong>：维护 LLM 网关（多组连接配置，单次仅一个生效）、密钥、模型；可做「连接测试」（最小代价探活）与「AI 功能自测」（用迷你样例走真实全链、不落库不扣配额）。</li>
              <li><strong>生成建议</strong>：对当前工位要素调用 LLM，经三轮校验（R1 结构 / R2 语义 / R3 数值）后产出候选建议。</li>
              <li><strong>红线与闭环</strong>：命中质量/人因红线的建议须先记录确认；送入后形成待补全 Case，审核通过才创建改善任务（来源 <code>ai</code>），否决记录保留审计。</li>
              <li>配额按用户限制调用次数，超额会拦截。</li>
            </ul>

            <h3 id="ai-waste">4.11 浪费识别（#/ai-waste/:id）</h3>
            <p>与 AI 建议相互独立的分析模块。点击「开始分析」会生成并保存完整浪费分析；AI 未启用或调用失败时会明确报错，不会以系统模板冒充成功：</p>
            <ul>
              <li><strong>分析覆盖</strong>：问题清单覆盖全部正常要素，按 VA/RNVA/NVA 口径记录 5W2H、动作经济与现场布置/身体/工具改善维度；不展示“有效/辅助/无效动素”分类。</li>
              <li><strong>措施与收益</strong>：浪费识别页只呈现问题与分析依据；拟定措施和参考收益统一在「改善闭环」查看、审核，未经现场验证不作为最终措施或确认收益。</li>
              <li>支持 AI 线与手工线两条来源；可整理「改善知识库」反哺后续分析。规则浪费基线默认折叠，按需展开查看。</li>
              <li>当前版本已有完整结果时，按钮显示「重新分析（新批次）」；确认后会再次调用 AI 并新建批次，原批次与结果保留，可在历史批次中追溯。</li>
              <li>结构/引用安全校验失败时整批拒绝；可配置的质量校验可选择拒绝或保留安全结果并标记「部分结果待复核」，普通失败重试复用失败批次。</li>
              <li>部分结果待复核时会显示批次原因；受影响问题不提出措施且节省估算为 0。人工确认问题成立无需填写内容；判定不成立时只需选择原因编号，默认预选「属于正常或必要作业」，可按实际改选。成立只记复核、不创建改善，之后再单独转入改善闭环。</li>
              <li>“不成立”是对待现场复核问题作正式判断：必须选择原因并留存复核轨迹，最终状态显示为“已忽略”；“忽略问题”不判断真假，只结束处理。两者都不会创建改善项。</li>
              <li>AI 浪费 Case 可在审核前修正识别类型；拒绝时使用 AW1–AW8 专属反馈原因。反馈按租户、浪费类型、ECRS 和动作类型聚合，只作为同类分析提醒，不会混入 AI 建议的拒绝反馈。</li>
            </ul>

            <h3 id="settings">4.12 设置中心（#/settings）</h3>
            <p>维护<strong>收益参数</strong>中的工厂小时费率与<strong>规则库</strong>。收益参数不再设置日产量、落地率或产线费率；旧参数不会自动转换为工厂费率。规则具有版本与操作人记录，历史版本可作为新版本回滚；权限由 settings:benefit-read/write 与 rule:read/write 控制。</p>
            <ul>
              <li>「AI 浪费识别校验策略」可结构化维护证据锚点阈值、VA/ECRS 允许值及识别词、数量上限，以及质量规则失败时“拒绝整批/人工复核”的处置方式。</li>
              <li>人工复核只保留安全条目并显示告警；待复核问题不提出措施且节省估算为 0。输出结构、输入 seq 归属、异常点隔离及有效输入等安全不变量不可关闭。</li>
              <li>浪费类型白名单仍在「浪费触发规则」维护。修改并发布后立即对新分析生效；旧版本保留，可回滚为新版本，不覆盖历史。</li>
            </ul>

            <h3 id="feedback">4.13 问题反馈（#/feedback）</h3>
            <p>登录用户可提交 Bug、功能建议或使用问题，并查看本人反馈；填写模块、影响、发生频率、复现步骤及预期/实际结果，避免提交密码、令牌等敏感信息。系统管理员可筛选反馈、维护状态和根因/解决方案，并导出脱敏 Markdown 或 JSON 交给 Agent 分析。反馈按租户隔离，导出不包含提交人身份，也不会自动调用外部 AI。</p>

            <h3 id="rbac">4.14 用户与权限中心（#/admin-users）</h3>
            <p>系统管理员在此管理账号、角色与审计：</p>
            <ul>
              <li>账号：审批注册、建号、分配角色、启停、代重置密码 / 下发重置码。</li>
              <li>角色与权限矩阵：按模块分组维护权限点，可查看权限变更审计。</li>
              <li>个人工作台按任务负责人 / 参与者区分；工位主数据另在产线总览按「我的工位 / 共享给我 / 全部工位」管理。</li>
            </ul>
          </section>

          {/* ============ 五、权限与角色 ============ */}
          <section id="roles" className="help-section">
            <h2>五、权限与角色</h2>
            <p>系统采用 RBAC（基于角色的访问控制）+ 多租户隔离，共 5 类角色、25 个权限点：</p>
            <table className="help-table">
              <thead><tr><th>角色</th><th>典型职责</th></tr></thead>
              <tbody>
                <tr><td>sys_admin / ie_admin</td><td>全量权限：用户、角色、主数据、所有工位与 AI 功能</td></tr>
                <tr><td>ie（IE 工程师）</td><td>建工位、分解、分析、生成并确认改善建议</td></tr>
                <tr><td>leader（产线管理者）</td><td>查看看板与改善任务，关注平衡率与瓶颈</td></tr>
                <tr><td>viewer（只读）</td><td>查看名称、指标与聚合，无编辑 / 生成权限</td></tr>
              </tbody>
            </table>
            <ul>
              <li>无权限的数据/页面一律不请求、不展示，越权访问返回 403。</li>
              <li>同租户内按角色限定可见范围；跨租户数据隔离。</li>
              <li>工位的「我的 / 共享给我 / 全部」视角由归属（owner）与共享授权决定。</li>
            </ul>
          </section>

          {/* ============ 六、常见问题 ============ */}
          <section id="faq" className="help-section">
            <h2>六、常见问题</h2>

            <h3>Q1：改判 VA 分类时提示被拦截？</h3>
            <p>改判必须带结构化理由标记 <code>[VA改判|原:x|新:y|理由:z|人:w|日期]</code>，缺理由会被后端 V1 校验拒绝。请在改判时补全理由。</p>

            <h3>Q2：为什么收益 / 节省工时算不出来？</h3>
            <p>年节省工时需要任务项目的下一自然年 CBCO Volume 与改善前后的全线瓶颈 CT；年化金额再乘「设置中心」维护的工厂小时费率。Volume 不可用时无法计算工时；费率缺失时仍会显示已算出的工时，但金额暂不计算。日产量和落地率不再参与收益公式。</p>

            <h3>Q3：AI 建议为什么都是「待审」？</h3>
            <p>这是设计原则（AI 三铁律之一）：AI 只提议、不终裁。建议送入改善闭环后先形成待补全 Case，审核通过后才创建改善任务；否决 / 忽略保留审计记录。</p>

            <h3>Q4：复测后旧数据还在吗？</h3>
            <p>在。复测会封存旧版本（只读），新录入写入最新版本。可在「改善对比」选任意两版做差异比对。</p>

            <h3>Q5：视频播不了 / 上传失败？</h3>
            <p>主流格式浏览器可原生解码；解码不了的会自动转码。超大 / 超长视频可能触发上限提示。如仍异常，优先确认文件编码与网络。</p>

            <h3>Q6：「双来源线」是什么？手工和 AI 数据会混吗？</h3>
            <p>不会。手工（manual）与 AI 自动分解（ai_assisted）两条线边界隔离：AI 写入先封存手工版再独占开新版，手工提交也不会被翻转为 AI 来源（见 3.5）。</p>

            <h3>Q7：忘记密码怎么办？</h3>
            <p>在登录页点「忘记密码」，由管理员下发 6 位重置码或代置临时口令（一次性）。重置成功后所有旧会话会被吊销。</p>

            <h3>Q8：重复或错误创建的改善任务怎么处理？</h3>
            <p>任务建立用户或管理员可在任务详情删除无业务数据的任务；已有分解、AI、改善或导出数据时不能删除，请归档以保留履历。</p>

            <h3>Q9：为什么规划里没有 Machine time，或新增工位没有出现在旧方案？</h3>
            <p>旧方案保留创建时的来源快照。分解工作台补齐设备自主运行区间或新增独立设备主体后，请用「复制此方案」生成新版本；新版本会按单循环标准样本重算未手工改动的工时，并将人员附属设备区间或独立设备主体映射为 Machine 计划项。纯设备主体按合格产量归一时长并参与工位 CT 上限；人员附属设备区间只显示，不计入 CT。动作类别映射为 Machine 时仍可按动作标准生成对应规划项。</p>

            <h3>Q10：产线平衡规划副本可以删除吗？</h3>
            <p>只有草稿可以删除；已送审、已发布的方案不能删除，且被后续副本引用的方案会受到保护。</p>
          </section>

          {/* ============ 七、附录 ============ */}
          <section id="appendix" className="help-section">
            <h2>七、附录</h2>

            <h3 id="glossary">7.1 术语表</h3>
            <table className="help-table">
              <thead><tr><th>术语</th><th>说明</th></tr></thead>
              <tbody>
                <tr><td>VA</td><td>Value Added，增值动作</td></tr>
                <tr><td>RNVA</td><td>Required Non-Value Added，必要非增值（只能压缩，不能直接删）</td></tr>
                <tr><td>NVA</td><td>Non-Value Added，非增值 / 纯浪费</td></tr>
                <tr><td>CT</td><td>Cycle Time，节拍时间（单工位作业时间）</td></tr>
                <tr><td>TT</td><td>Total Time，总工时</td></tr>
                <tr><td>线平衡率</td><td>各工位 CT 均值 / 瓶颈 CT，衡量产线负荷均衡程度</td></tr>
                <tr><td>ECRS</td><td>取消(Eliminate) / 合并(Combine) / 重排(Rearrange) / 简化(Simplify)</td></tr>
                <tr><td>CMC</td><td>产能系统，本平台主数据的唯一来源（只读）</td></tr>
                <tr><td>ST</td><td>Standard Time，标准工时</td></tr>
              </tbody>
            </table>

            <h3 id="shortcuts">7.2 工作台快捷键速查</h3>
            <table className="help-table">
              <thead><tr><th>快捷键</th><th>作用</th></tr></thead>
              <tbody>
                <tr><td><span className="help-kbd">Tab</span> / <span className="help-kbd">Enter</span> / <span className="help-kbd">Space</span></td><td>遍历人员/设备时间块；Enter 或 Space 选中。焦点在时间块上时，Space 不触发播放</td></tr>
                <tr><td><span className="help-kbd">Space</span></td><td>播放 / 暂停（选中要素时播放该片段；时间块聚焦时改为选中）</td></tr>
                <tr><td><span className="help-kbd">L</span></td><td>按住前进播放，松开即停</td></tr>
                <tr><td><span className="help-kbd">J</span></td><td>按住倒放（<span className="help-kbd">Shift</span>+<span className="help-kbd">J</span> = 一步 10 帧）</td></tr>
                <tr><td><span className="help-kbd">K</span></td><td>暂停</td></tr>
                <tr><td><span className="help-kbd">←</span> <span className="help-kbd">→</span></td><td>逐帧进退</td></tr>
                <tr><td><span className="help-kbd">Shift</span>+<span className="help-kbd">←</span> <span className="help-kbd">→</span></td><td>按秒跳转</td></tr>
                <tr><td><span className="help-kbd">↑</span> <span className="help-kbd">↓</span></td><td>跳到上一 / 下一要素边界</td></tr>
                <tr><td><span className="help-kbd">I</span> / <span className="help-kbd">O</span></td><td>设起点 / 设止点（先 <span className="help-kbd">←</span><span className="help-kbd">→</span> 逐帧对准；O 后泳道定位到新止点）</td></tr>
                <tr><td><span className="help-kbd">,</span> <span className="help-kbd">.</span> / <span className="help-kbd">[</span> <span className="help-kbd">]</span></td><td>起点 / 止点 ±1 帧（<span className="help-kbd">Shift</span> = 10 帧）</td></tr>
                <tr><td><span className="help-kbd">F</span></td><td>全屏工作台</td></tr>
                <tr><td><span className="help-kbd">S</span></td><td>在播放头分割要素</td></tr>
                <tr><td><span className="help-kbd">N</span> / <span className="help-kbd">D</span></td><td>新增要素 / 同上新增（沿用末条属性）</td></tr>
                <tr><td><span className="help-kbd">1</span> <span className="help-kbd">2</span> <span className="help-kbd">3</span></td><td>手别：左 / 右 / 双</td></tr>
                <tr><td><span className="help-kbd">Del</span></td><td>删除选中要素（30 秒内可撤销）</td></tr>
                <tr><td><span className="help-kbd">Ctrl</span>+<span className="help-kbd">Enter</span></td><td>完成·下一个（记录本条并跳下一要素）</td></tr>
                <tr><td><span className="help-kbd">Ctrl</span>+<span className="help-kbd">K</span></td><td>打开工具箱</td></tr>
                <tr><td><span className="help-kbd">?</span></td><td>打开快捷键帮助浮层</td></tr>
              </tbody>
            </table>
            <p className="muted">注：输入框聚焦时全局快捷键会暂时让位给文本编辑，完成输入后再按快捷键即可。</p>
          </section>
        </div>
      </div>
    </div>
  );
}
