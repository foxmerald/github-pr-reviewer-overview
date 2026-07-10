(() => {
  const PAGE_PATH_PATTERN = /^\/[^/]+\/[^/]+\/pulls\/?$/
  const LOADING_MESSAGE = 'Loading reviewers...'
  const EMPTY_MESSAGE = 'No reviewers'
  const ERROR_MESSAGE = 'Reviewers unavailable'
  const HYDRATE_DELAY_MS = 100
  const HYDRATE_RETRY_DELAY_MS = 150
  const MAX_HYDRATE_ATTEMPTS = 10
  const ROW_SELECTOR = '.js-issue-row'
  const ROW_INNER_SELECTOR = '.d-flex.Box-row--drag-hide.position-relative'
  const ROW_METADATA_SELECTOR = '.flex-shrink-0.col-4.col-md-3.pt-2.text-right.tmp-pr-3.no-wrap.d-flex.hide-sm'
  const PR_LINK_SELECTOR = 'a[data-hovercard-type="pull_request"]'
  const MOBILE_LINK_SELECTOR = 'a.d-block.d-md-none.position-absolute'
  const REVIEWERS_FORM_SELECTOR = 'form[aria-label="Select reviewers"]'
  const REVIEWER_NAME_SELECTOR = '[data-assignee-name]'
  const REVIEWER_TOOLTIP_SELECTOR = 'tool-tip'
  const COLUMN_CLASS = 'gh-pr-reviewer-overview-cell'
  const fetchCache = new Map()

  let observer = null
  let observedRoot = null
  let hydrateTimer = null

  const STATUS_MAP = [
    { id: 'changes-requested', label: 'Changes requested', pattern: /(requested changes|changes requested)/i },
    { id: 'approved', label: 'Approved', pattern: /approved these changes/i },
    { id: 'reviewed', label: 'Reviewed', pattern: /(left review comments|reviewed|commented on the pull request)/i },
    { id: 'open', label: 'Open', pattern: /(awaiting review|awaiting requested review|review requested|requested your review|requested review from)/i }
  ]

  function init() {
    startObserver()
    scheduleHydrate()
  }

  function isPullListPage() {
    return PAGE_PATH_PATTERN.test(window.location.pathname)
  }

  function startObserver() {
    if (observer) {
      observeDomRoot()
      return
    }

    observer = new MutationObserver(() => {
      scheduleHydrate()
    })

    observeDomRoot()

    document.addEventListener('turbo:load', scheduleHydrate)
    document.addEventListener('turbo:render', scheduleHydrate)
    document.addEventListener('turbo:before-render', observeDomRoot)
    window.addEventListener('pageshow', scheduleHydrate)
    document.addEventListener('pjax:end', scheduleHydrate)
    window.addEventListener('popstate', scheduleHydrate)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        scheduleHydrate()
      }
    })
  }

  function observeDomRoot() {
    const nextRoot = document.documentElement
    if (!observer || !nextRoot || observedRoot === nextRoot) {
      return
    }

    observer.disconnect()
    observer.observe(nextRoot, {
      childList: true,
      subtree: true
    })
    observedRoot = nextRoot
  }

  function scheduleHydrate() {
    observeDomRoot()

    if (!isPullListPage()) {
      return
    }

    window.clearTimeout(hydrateTimer)
    hydrateTimer = window.setTimeout(() => {
      hydrateRows(0)
    }, HYDRATE_DELAY_MS)
  }

  function hydrateRows(attempt) {
    const rows = Array.from(document.querySelectorAll(ROW_SELECTOR))
    if (rows.length === 0) {
      if (attempt < MAX_HYDRATE_ATTEMPTS) {
        window.clearTimeout(hydrateTimer)
        hydrateTimer = window.setTimeout(() => {
          hydrateRows(attempt + 1)
        }, HYDRATE_RETRY_DELAY_MS)
      }

      return
    }

    rows.forEach((row) => {
      const link = row.querySelector(PR_LINK_SELECTOR)
      if (!link) {
        return
      }

      const cell = ensureCell(row)
      if (!cell || cell.dataset.ghReviewerLoaded === 'true' || cell.dataset.ghReviewerLoaded === 'pending' || cell.dataset.ghReviewerLoaded === 'error') {
        return
      }

      cell.dataset.ghReviewerLoaded = 'pending'
      renderMessage(cell, LOADING_MESSAGE)
      loadReviewers(link.href, cell)
    })
  }

  function ensureCell(row) {
    const metadataRow = row.querySelector(ROW_METADATA_SELECTOR)
    if (!metadataRow) {
      return null
    }

    let cell = metadataRow.querySelector(`.${COLUMN_CLASS}`)
    if (cell) {
      return cell
    }

    cell = metadataRow.querySelector(':scope > span:first-child')
    if (!cell) {
      return null
    }

    cell.classList.remove('flex-1', 'flex-shrink-0')
    cell.classList.add(COLUMN_CLASS)
    cell.setAttribute('aria-live', 'polite')

    return cell
  }

  async function loadReviewers(prUrl, cell) {
    try {
      const reviewers = await getReviewers(prUrl)
      renderReviewers(cell, reviewers)
      cell.dataset.ghReviewerLoaded = 'true'
    } catch {
      renderMessage(cell, ERROR_MESSAGE)
      cell.dataset.ghReviewerLoaded = 'error'
    }
  }

  function getReviewers(prUrl) {
    if (!fetchCache.has(prUrl)) {
      const request = fetch(prUrl, {
        credentials: 'include'
      })
        .then((response) => {
          if (!response.ok) {
            throw new Error(`Unexpected response ${response.status}`)
          }

          return response.text()
        })
        .then(parseReviewers)
        .catch((error) => {
          fetchCache.delete(prUrl)
          throw error
        })

      fetchCache.set(prUrl, request)
    }

    return fetchCache.get(prUrl)
  }

  function parseReviewers(html) {
    const parser = new DOMParser()
    const doc = parser.parseFromString(html, 'text/html')

    if (isLoginOrAccessInterstitial(doc)) {
      throw new Error('GitHub session was not available for PR fetch')
    }

    const reviewersForm = doc.querySelector(REVIEWERS_FORM_SELECTOR)
    if (reviewersForm) {
      const reviewers = parseReviewersFromContainer(reviewersForm)
      if (reviewers.length > 0) {
        return reviewers
      }

      if (containsExplicitNoReviewers(reviewersForm)) {
        return []
      }

      const lines = extractLines(reviewersForm)
      if (isEmptyReviewersSection(lines) || !containsReviewerStatusSignals(reviewersForm, lines)) {
        return []
      }

      throw new Error('Reviewer form was present but no reviewer entries could be parsed')
    }

    const heading = Array.from(doc.querySelectorAll('h2, h3, h4')).find((element) => {
      return normalizeText(element.textContent) === 'Reviewers'
    })

    if (!heading) {
      const fallbackReviewers = parseReviewersFromContainer(doc)
      if (fallbackReviewers.length > 0) {
        return fallbackReviewers
      }

      throw new Error('Reviewers section was not found in PR page HTML')
    }

    const section = heading.parentElement || extractSectionContent(doc, heading)
    const reviewerRows = parseReviewersFromContainer(section)

    if (reviewerRows.length > 0) {
      return reviewerRows
    }

    if (containsExplicitNoReviewers(section)) {
      return []
    }

    const lines = extractLines(extractSectionContent(doc, heading))
    const lineReviewers = linesToReviewers(lines)
    if (lineReviewers.length > 0) {
      return lineReviewers
    }

    if (isEmptyReviewersSection(lines) || !containsReviewerStatusSignals(section, lines)) {
      return []
    }

    throw new Error('Reviewers section was found but could not be parsed')
  }

  function parseReviewersFromContainer(container) {
    const reviewersFromRows = Array.from(container.querySelectorAll(REVIEWER_NAME_SELECTOR))
      .map((reviewerElement) => parseReviewerRow(reviewerElement.closest('.mb-2') || reviewerElement.parentElement))
      .filter(Boolean)

    if (reviewersFromRows.length > 0) {
      return deduplicateReviewers(reviewersFromRows)
    }

    const reviewersFromTooltips = Array.from(container.querySelectorAll(REVIEWER_TOOLTIP_SELECTOR))
      .map((tooltip) => parseReviewerTooltip(normalizeText(tooltip.textContent || '')))
      .filter(Boolean)

    return deduplicateReviewers(reviewersFromTooltips)
  }

  function parseReviewerRow(row) {
    if (!row) {
      return null
    }

    const reviewerElement = row.querySelector(REVIEWER_NAME_SELECTOR)
    const name = reviewerElement?.getAttribute('data-assignee-name') || normalizeText(reviewerElement?.textContent || '')

    if (!name) {
      return null
    }

    const statusTooltip = Array.from(row.querySelectorAll(REVIEWER_TOOLTIP_SELECTOR))
      .map((tooltip) => normalizeText(tooltip.textContent || ''))
      .find((text) => Boolean(classifyStatus(text)))

    if (!statusTooltip) {
      return null
    }

    const status = classifyStatus(statusTooltip)
    if (!status) {
      return null
    }

    return {
      name,
      status: status.id,
      label: status.label
    }
  }

  function parseReviewerTooltip(text) {
    if (!text) {
      return null
    }

    const status = classifyStatus(text)
    if (!status) {
      return null
    }

    const name = extractReviewerNameFromTooltip(text, status.id)
    if (!name) {
      return null
    }

    return {
      name,
      status: status.id,
      label: status.label
    }
  }

  function extractReviewerNameFromTooltip(text, statusId) {
    const patternsByStatus = {
      approved: /^(.*?) approved these changes$/i,
      reviewed: /^(.*?) left review comments$/i,
      'changes-requested': /^(.*?) requested changes$/i,
      open: /^(?:Awaiting requested review from|Requested review from|Awaiting review from) (.*?)$/i
    }

    const pattern = patternsByStatus[statusId]
    const match = pattern ? text.match(pattern) : null
    return match ? normalizeText(match[1]) : null
  }

  function extractSectionContent(doc, heading) {
    const wrapper = doc.createElement('div')
    let sibling = heading.nextSibling

    while (sibling) {
      if (sibling.nodeType === Node.ELEMENT_NODE && /^H[1-6]$/.test(sibling.tagName)) {
        break
      }

      wrapper.appendChild(sibling.cloneNode(true))
      sibling = sibling.nextSibling
    }

    if (wrapper.childNodes.length > 0) {
      return wrapper
    }

    return heading.parentElement || wrapper
  }

  function isLoginOrAccessInterstitial(doc) {
    const title = normalizeText(doc.title || '')
    const bodyText = normalizeText(doc.body?.textContent || '')

    return title.startsWith('Sign in') ||
      title.startsWith('Page not found') ||
      /return_to=https?:\/\//i.test(bodyText) ||
      /you must be signed in/i.test(bodyText)
  }

  function containsExplicitNoReviewers(container) {
    const text = normalizeText(container.textContent || '')
    return /\bNo reviewers\b/i.test(text)
  }

  function extractLines(section) {
    const text = section.innerText || section.textContent || ''
    return text
      .split(/\n+/)
      .map((line) => normalizeText(line))
      .filter(Boolean)
  }

  function linesToReviewers(lines) {
    if (lines.some((line) => /^No reviewers$/i.test(line))) {
      return []
    }

    const reviewers = []
    let currentReviewer = null

    lines.forEach((line) => {
      const name = extractReviewerName(line)
      if (name) {
        if (!currentReviewer || currentReviewer.name !== name) {
          if (currentReviewer) {
            reviewers.push(currentReviewer)
          }

          currentReviewer = {
            name,
            status: 'open',
            label: 'Open'
          }
        }

        return
      }

      if (!currentReviewer) {
        return
      }

      if (!line.toLowerCase().includes(currentReviewer.name.toLowerCase())) {
        return
      }

      const status = classifyStatus(line)
      if (status) {
        currentReviewer.status = status.id
        currentReviewer.label = status.label
      }
    })

    if (currentReviewer) {
      reviewers.push(currentReviewer)
    }

    return deduplicateReviewers(reviewers)
  }

  function isEmptyReviewersSection(lines) {
    if (lines.length === 0) {
      return true
    }

    return lines.every((line) => {
      return /^reviewers$/i.test(line) ||
        /^review$/i.test(line) ||
        /^suggested reviewers$/i.test(line) ||
        /^none$/i.test(line) ||
        /^none yet$/i.test(line)
    })
  }

  function containsReviewerStatusSignals(container, lines = extractLines(container)) {
    const tooltipSignals = Array.from(container.querySelectorAll(REVIEWER_TOOLTIP_SELECTOR))
      .map((tooltip) => normalizeText(tooltip.textContent || ''))
      .some((text) => Boolean(classifyStatus(text)))

    if (tooltipSignals) {
      return true
    }

    return lines.some((line) => Boolean(classifyStatus(line)))
  }

  function extractReviewerName(line) {
    const match = line.match(/^@?([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?)$/)
    return match ? match[1] : null
  }

  function classifyStatus(line) {
    return STATUS_MAP.find((status) => status.pattern.test(line)) || null
  }

  function deduplicateReviewers(reviewers) {
    const byName = new Map()

    reviewers.forEach((reviewer) => {
      const existing = byName.get(reviewer.name)
      if (!existing) {
        byName.set(reviewer.name, reviewer)
        return
      }

      if (existing.status === 'open' && reviewer.status !== 'open') {
        byName.set(reviewer.name, reviewer)
      }
    })

    return Array.from(byName.values())
  }

  function renderReviewers(cell, reviewers) {
    cell.innerHTML = ''

    if (reviewers.length === 0) {
      renderMessage(cell, EMPTY_MESSAGE)
      return
    }

    const list = document.createElement('div')
    list.className = 'gh-pr-reviewer-overview-list'

    reviewers.forEach((reviewer) => {
      const item = document.createElement('div')
      item.className = 'gh-pr-reviewer-overview-item'

      const name = document.createElement('span')
      name.className = 'gh-pr-reviewer-overview-name'
      name.textContent = reviewer.name

      const badge = renderStatusIcon(reviewer.status, reviewer.label)

      item.append(name, badge)
      list.appendChild(item)
    })

    cell.appendChild(list)
  }

  function renderMessage(cell, text) {
    cell.innerHTML = ''

    const message = document.createElement('span')
    message.className = 'gh-pr-reviewer-overview-empty'
    message.textContent = text

    cell.appendChild(message)
  }

  function renderStatusIcon(status, label) {
    const wrapper = document.createElement('span')
    wrapper.className = `gh-pr-reviewer-overview-icon is-${status}`
    wrapper.title = label
    wrapper.setAttribute('aria-label', label)

    if (status === 'approved') {
      wrapper.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"></path></svg>'
      return wrapper
    }

    if (status === 'changes-requested') {
      wrapper.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z"></path></svg>'
      return wrapper
    }

    if (status === 'reviewed') {
      wrapper.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M1 2.75C1 1.784 1.784 1 2.75 1h10.5c.966 0 1.75.784 1.75 1.75v7.5A1.75 1.75 0 0 1 13.25 12H9.06l-2.573 2.573A1.458 1.458 0 0 1 4 13.543V12H2.75A1.75 1.75 0 0 1 1 10.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h4.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"></path></svg>'
      return wrapper
    }

    wrapper.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M8 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z"></path></svg>'
    return wrapper
  }

  function normalizeText(value) {
    return value.replace(/\s+/g, ' ').trim()
  }

  init()
})()