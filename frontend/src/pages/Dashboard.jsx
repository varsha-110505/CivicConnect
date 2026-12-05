import { useCallback, useEffect, useRef, useState } from "react";
import {
  MapContainer,
  TileLayer,
  Marker,
  useMapEvents,
} from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "leaflet";
import api from "../services/api";
import "./DashboardLayout.css";
import "./DashboardPhotoStyles.css";
import "./DashboardUXFixes.css";
import { io } from "socket.io-client";

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl:
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon-2x.png",
  iconUrl:
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-icon.png",
  shadowUrl:
    "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/images/marker-shadow.png",
});

const COMPLETED_STATUSES = new Set(["RESOLVED", "VERIFIED", "CLOSED"]);
const EXCLUDED_FROM_ONGOING = new Set([
  ...COMPLETED_STATUSES,
  "REJECTED",
  "DUPLICATE",
  "CANCELLED",
]);

function readStoredUser() {
  try {
    const rawUser = localStorage.getItem("user");
    return rawUser ? JSON.parse(rawUser) : {};
  } catch {
    return {};
  }
}

function responseRows(response) {
  const payload =
    response?.data?.data ??
    response?.data?.categories ??
    response?.data?.issues ??
    response?.data;

  return Array.isArray(payload) ? payload : [];
}

function normalizedStatus(issue) {
  return String(issue?.status || "REPORTED").toUpperCase();
}

const CATEGORY_PRESENTATION = {
  ROAD_DAMAGE: {
    label: "Road damage",
    description: "Potholes, cracks and damaged roads",
    icon: "🛣️",
    theme: "road",
  },
  GARBAGE: {
    label: "Waste & garbage",
    description: "Litter, overflowing bins and waste",
    icon: "🗑️",
    theme: "waste",
  },
  STREETLIGHT: {
    label: "Street lighting",
    description: "Broken or non-working streetlights",
    icon: "💡",
    theme: "light",
  },
  WATER_LEAKAGE: {
    label: "Water leakage",
    description: "Leaking pipes and water wastage",
    icon: "💧",
    theme: "water",
  },
  DRAINAGE: {
    label: "Drainage",
    description: "Blocked drains and local flooding",
    icon: "🌧️",
    theme: "drainage",
  },
  TRAFFIC: {
    label: "Traffic & signals",
    description: "Traffic lights, signs and road safety",
    icon: "🚦",
    theme: "traffic",
  },
  OTHER: {
    label: "Other issue",
    description: "Anything outside the listed categories",
    icon: "📍",
    theme: "other",
  },
};

function getCategoryPresentation(category) {
  const key = String(category?.name || "")
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_");

  if (CATEGORY_PRESENTATION[key]) {
    return CATEGORY_PRESENTATION[key];
  }

  const fallbackLabel = String(category?.name || "Other issue")
    .toLowerCase()
    .replace(/_/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

  return {
    label: fallbackLabel,
    description: "Select this category for your report",
    icon: "📍",
    theme: "other",
  };
}

function LocationPicker({ position, setPosition }) {
  useMapEvents({
    click(event) {
      setPosition([event.latlng.lat, event.latlng.lng]);
    },
  });

  return position ? <Marker position={position} /> : null;
}

function Dashboard() {
  const token = localStorage.getItem("token");
  const [user] = useState(readStoredUser);

  const roleId = Number(user?.role_id);
  const isCitizen = roleId === 1;
  const isOfficer = roleId === 2;

  const profileRef = useRef(null);
  const categoryPickerRef = useRef(null);
  const cameraInputRef = useRef(null);
  const galleryInputRef = useRef(null);
  const replaceFirstCameraPhotoRef = useRef(false);
  const serverPhotoUrlsRef = useRef(new Set());
  const selectedPhotoUrlsRef = useRef(new Set());

  const [categories, setCategories] = useState([]);
  const [issues, setIssues] = useState([]);
  const [activeFilter, setActiveFilter] = useState("ALL");
  const [activeView, setActiveView] = useState("REPORT");

  const [profileOpen, setProfileOpen] = useState(false);
  const [categoryOpen, setCategoryOpen] = useState(false);

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [severity, setSeverity] = useState(3);
  const [address, setAddress] = useState("");
  const [position, setPosition] = useState(null);
  const [selectedPhotos, setSelectedPhotos] = useState([]);

  const [imageAnalysis, setImageAnalysis] = useState(null);
  const [analyzingImage, setAnalyzingImage] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  const [aiDraftApplied, setAiDraftApplied] = useState(false);

  const [loadingData, setLoadingData] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const hydrateIssuePhotos = useCallback(
    async (rows) => {
      const nextObjectUrls = new Set();

      const hydratedRows = await Promise.all(
        rows.map(async (issue) => {
          const issueId = issue.id ?? issue.issue_id;
          const sourceAttachments = Array.isArray(issue.attachments)
            ? issue.attachments
            : [];

          const attachments = await Promise.all(
            sourceAttachments.map(async (attachment) => {
              try {
                const response = await api.get(
                  `/issues/${issueId}/attachments/${attachment.id}`,
                  {
                    responseType: "blob",
                    headers: {
                      Authorization: `Bearer ${token}`,
                    },
                  }
                );

                const previewUrl = URL.createObjectURL(response.data);
                nextObjectUrls.add(previewUrl);

                return {
                  ...attachment,
                  previewUrl,
                };
              } catch (photoError) {
                console.warn(
                  `Could not load photo for issue ${issueId}:`,
                  photoError
                );

                return {
                  ...attachment,
                  previewUrl: null,
                };
              }
            })
          );

          return {
            ...issue,
            attachments,
          };
        })
      );

      serverPhotoUrlsRef.current.forEach((url) =>
        URL.revokeObjectURL(url)
      );

      serverPhotoUrlsRef.current = nextObjectUrls;

      return hydratedRows;
    },
    [token]
  );

  const loadData = useCallback(async () => {
    setLoadingData(true);
    setError("");

    try {
      let issueRows = [];

      if (isCitizen) {
        const [categoryResult, issueResult] = await Promise.allSettled([
          api.get("/categories"),
          api.get("/issues/my", {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          }),
        ]);

        if (categoryResult.status === "fulfilled") {
          setCategories(responseRows(categoryResult.value));
        } else {
          console.error(
            "Category request failed:",
            categoryResult.reason
          );

          setCategories([]);

          setError(
            "Failed to fetch categories. Please refresh and try again."
          );
        }

        if (issueResult.status === "fulfilled") {
          issueRows = responseRows(issueResult.value);
        } else {
          throw issueResult.reason;
        }
      } else if (isOfficer) {
        const response = await api.get("/issues/assigned", {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        issueRows = responseRows(response);
      } else if (roleId === 3 || roleId === 4) {
        const response = await api.get("/issues/department", {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        issueRows = responseRows(response);
      } else {
        throw new Error(
          "Your account role could not be identified. Please sign in again."
        );
      }

      const issuesWithPhotos = await hydrateIssuePhotos(issueRows);
      setIssues(issuesWithPhotos);
    } catch (loadError) {
      console.error("Dashboard data request failed:", loadError);

      setError(
        loadError?.response?.data?.message ||
          loadError?.message ||
          "Failed to load dashboard data."
      );
    } finally {
      setLoadingData(false);
    }
  }, [hydrateIssuePhotos, isCitizen, isOfficer, roleId, token]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadData();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [loadData]);

  useEffect(
    () => () => {
      serverPhotoUrlsRef.current.forEach((url) =>
        URL.revokeObjectURL(url)
      );

      selectedPhotoUrlsRef.current.forEach((url) =>
        URL.revokeObjectURL(url)
      );

      serverPhotoUrlsRef.current.clear();
      selectedPhotoUrlsRef.current.clear();
    },
    []
  );

  useEffect(() => {
    function closePopoversOnOutsideClick(event) {
      if (
        profileRef.current &&
        !profileRef.current.contains(event.target)
      ) {
        setProfileOpen(false);
      }

      if (
        categoryPickerRef.current &&
        !categoryPickerRef.current.contains(event.target)
      ) {
        setCategoryOpen(false);
      }
    }

    function closePopoversOnEscape(event) {
      if (event.key === "Escape") {
        setProfileOpen(false);
        setCategoryOpen(false);
      }
    }

    document.addEventListener(
      "mousedown",
      closePopoversOnOutsideClick
    );

    document.addEventListener(
      "keydown",
      closePopoversOnEscape
    );

    return () => {
      document.removeEventListener(
        "mousedown",
        closePopoversOnOutsideClick
      );

      document.removeEventListener(
        "keydown",
        closePopoversOnEscape
      );
    };
  }, []);

  const ongoingIssues = issues.filter(
    (issue) =>
      !EXCLUDED_FROM_ONGOING.has(normalizedStatus(issue))
  );

  const completedIssues = issues.filter((issue) =>
    COMPLETED_STATUSES.has(normalizedStatus(issue))
  );

  const filteredIssues =
    activeFilter === "ONGOING"
      ? ongoingIssues
      : activeFilter === "COMPLETED"
        ? completedIssues
        : issues;

  const selectedCategory = categories.find(
    (category) => String(category.id) === String(categoryId)
  );

  const selectedCategoryPresentation = selectedCategory
    ? getCategoryPresentation(selectedCategory)
    : null;

  function handlePhotoSelection(event, source = "gallery") {
    const selectedFiles = Array.from(event.target.files || []);
    event.target.value = "";

    const replaceFirstPhoto =
      source === "camera" &&
      replaceFirstCameraPhotoRef.current &&
      selectedPhotos.length > 0;

    replaceFirstCameraPhotoRef.current = false;

    if (selectedFiles.length === 0) return;

    const files =
      source === "camera"
        ? selectedFiles.slice(0, 1)
        : selectedFiles;

    const resultingCount = replaceFirstPhoto
      ? selectedPhotos.length
      : selectedPhotos.length + files.length;

    if (resultingCount > 3) {
      setError("You can attach up to 3 photos per report.");
      return;
    }

    const allowedTypes = new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);

    const invalidType = files.find(
      (file) => !allowedTypes.has(file.type)
    );

    if (invalidType) {
      setError("Photos must be JPG, PNG, or WebP images.");
      return;
    }

    const oversized = files.find(
      (file) => file.size > 5 * 1024 * 1024
    );

    if (oversized) {
      setError("Each photo must be 5 MB or smaller.");
      return;
    }

    const newPhotos = files.map((file) => {
      const previewUrl = URL.createObjectURL(file);
      selectedPhotoUrlsRef.current.add(previewUrl);

      return {
        file,
        previewUrl,
      };
    });

    if (replaceFirstPhoto && newPhotos.length > 0) {
      const previousFirstPhoto = selectedPhotos[0];

      if (previousFirstPhoto) {
        URL.revokeObjectURL(previousFirstPhoto.previewUrl);

        selectedPhotoUrlsRef.current.delete(
          previousFirstPhoto.previewUrl
        );
      }

      setSelectedPhotos((current) =>
        current.map((photo, index) =>
          index === 0 ? newPhotos[0] : photo
        )
      );
    } else {
      setSelectedPhotos((current) => [
        ...current,
        ...newPhotos,
      ]);
    }

    setImageAnalysis(null);
    setAnalysisError("");
    setAiDraftApplied(false);
    setError("");
  }

  async function analyzeSelectedPhoto() {
    if (!selectedPhotos.length) {
      setAnalysisError(
        "Choose a photo before asking Gemini to analyze it."
      );
      return;
    }

    setAnalyzingImage(true);
    setAnalysisError("");
    setImageAnalysis(null);
    setAiDraftApplied(false);

    try {
      const formData = new FormData();
      formData.append("photos", selectedPhotos[0].file);

      const response = await api.post(
  "/issues/analyze-image",
  formData,
  {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "multipart/form-data",
    },
  }
);

      const payload =
        response?.data?.data ??
        response?.data?.analysis ??
        response?.data?.result ??
        response?.data;

      if (
        !payload ||
        (!payload.category && !payload.suggested_category)
      ) {
        throw new Error(
          "Gemini returned an incomplete suggestion. Try again or choose a category manually."
        );
      }

      setImageAnalysis(payload);
    } catch (analysisRequestError) {
      console.error(
        "Gemini image analysis failed:",
        analysisRequestError
      );

      setAnalysisError(
        analysisRequestError?.response?.data?.message ||
          analysisRequestError?.message ||
          "Image analysis is temporarily unavailable. You can still complete the report manually."
      );
    } finally {
      setAnalyzingImage(false);
    }
  }

  function acceptImageSuggestion() {
    if (
      !imageAnalysis ||
      imageAnalysis.is_civic_issue === false
    ) {
      return;
    }

    const normalizedKey = (value) =>
      String(value || "")
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, "_");

    const suggestedCategory =
      imageAnalysis.suggested_category ||
      imageAnalysis.category ||
      imageAnalysis.category_name;

    const suggestedCategoryId = imageAnalysis.category_id;

    const matchedCategory = categories.find((category) => {
      if (
        suggestedCategoryId != null &&
        String(category.id ?? category.category_id) ===
          String(suggestedCategoryId)
      ) {
        return true;
      }

      return [
        category.name,
        category.code,
        category.category_code,
        category.slug,
      ].some(
        (value) =>
          normalizedKey(value) ===
          normalizedKey(suggestedCategory)
      ) ||
        normalizedKey(category.category_name) ===
          normalizedKey(suggestedCategory);
    });

    const summary = String(
      imageAnalysis.suggested_description ||
        imageAnalysis.description ||
        imageAnalysis.summary ||
        ""
    ).trim();

    const visualEvidence = String(
      imageAnalysis.visual_evidence || ""
    ).trim();

    const generatedDescription =
      summary &&
      visualEvidence &&
      !summary.toLowerCase().includes(
        visualEvidence.toLowerCase()
      )
        ? `${summary}\n\nVisible evidence: ${visualEvidence}`
        : summary || visualEvidence;

    const titleSuggestion = String(
      imageAnalysis.suggested_title ||
        imageAnalysis.title ||
        ""
    ).trim();

    const titleFromSummary = (
      summary ||
      visualEvidence ||
      "Civic issue identified from photo"
    )
      .replace(/[\r\n]+/g, " ")
      .replace(/[.?!].*$/, "")
      .trim();

    const finalTitle = (
      titleSuggestion ||
      titleFromSummary ||
      "Civic issue from photo"
    ).slice(0, 160);

    const rawSeverity = Number(
      imageAnalysis.suggested_severity ??
        imageAnalysis.severity ??
        3
    );

    const finalSeverity = Number.isFinite(rawSeverity)
      ? Math.min(5, Math.max(1, Math.round(rawSeverity)))
      : 3;

    setTitle(finalTitle);
    setDescription(generatedDescription);
    setSeverity(finalSeverity);

    if (matchedCategory) {
      setCategoryId(
        String(matchedCategory.id ?? matchedCategory.category_id)
      );

      setCategoryOpen(false);

      setMessage(
        "AI draft applied. Review and edit the suggested fields before submitting."
      );

      setAnalysisError("");
      setError("");
    } else {
      setMessage(
        "AI draft applied. Please choose the category manually before submitting."
      );

      setAnalysisError(
        "Gemini's category did not match a category configured in CivicConnect. The title, description, and severity were filled; please select the category manually."
      );
    }

    setAiDraftApplied(true);
  }

  function chooseCategoryManually() {
    setCategoryOpen(true);

    setAnalysisError(
      "Choose the correct category in the report form. You can still edit the other suggested fields."
    );
  }

  function openReports(filter = "ALL") {
    setActiveFilter(filter);
    setActiveView("REPORTS");
    setError("");
    setMessage("");
  }

  function openReportForm() {
    setActiveView("REPORT");
    setError("");
    setMessage("");
  }

  function removeSelectedPhoto(index) {
    const photo = selectedPhotos[index];

    if (photo) {
      URL.revokeObjectURL(photo.previewUrl);

      selectedPhotoUrlsRef.current.delete(
        photo.previewUrl
      );
    }

    setSelectedPhotos((current) =>
      current.filter((_, photoIndex) => photoIndex !== index)
    );

    setImageAnalysis(null);
    setAnalysisError("");
    setAiDraftApplied(false);
  }

  function clearSelectedPhotos() {
    selectedPhotos.forEach((photo) => {
      URL.revokeObjectURL(photo.previewUrl);

      selectedPhotoUrlsRef.current.delete(
        photo.previewUrl
      );
    });

    setSelectedPhotos([]);
    setImageAnalysis(null);
    setAnalysisError("");
    setAiDraftApplied(false);
  }

  async function submitIssue(event) {
    event.preventDefault();

    setError("");
    setMessage("");

    if (!position) {
      setError("Please select the issue location on the map.");
      return;
    }

    if (!categoryId) {
      setError("Please select a category.");
      return;
    }

    if (!title.trim()) {
      setError("Please enter a report title.");
      return;
    }

    if (!description.trim()) {
      setError("Please enter a report description.");
      return;
    }

    setSubmitting(true);

    try {
      const formData = new FormData();

      formData.append("title", title.trim());
      formData.append("description", description.trim());
      formData.append(
        "categoryId",
        String(Number(categoryId))
      );
      formData.append(
        "citizenSeverity",
        String(Number(severity))
      );
      formData.append(
        "latitude",
        String(position[0])
      );
      formData.append(
        "longitude",
        String(position[1])
      );
      formData.append("address", address.trim());

      selectedPhotos.forEach(({ file }) =>
        formData.append("photos", file)
      );

      await api.post("/issues", formData, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "multipart/form-data",
        },
      });

      setTitle("");
      setDescription("");
      setCategoryId("");
      setSeverity(3);
      setAddress("");
      setPosition(null);

      clearSelectedPhotos();

      setActiveFilter("ALL");
      setActiveView("REPORTS");

      setMessage("Your issue was reported successfully.");

      await loadData();
    } catch (submitError) {
      console.error(
        "Issue submission failed:",
        submitError
      );

      setError(
        submitError?.response?.data?.message ||
          "Failed to report the issue. Please try again."
      );
    } finally {
      setSubmitting(false);
    }
  }

  
async function updateStatus(issueId, status, reason = null) {
  setError("");
  setMessage("");

  try {
    await api.patch(
      `/issues/${issueId}/status`,
      { status, reason },
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    );

    const messages = {
      IN_PROGRESS: "Work has started on this issue.",
      RESOLVED: "Issue marked as resolved.",
      VERIFIED: "Resolution verified successfully.",
      CLOSED: "Issue has been closed.",
      REOPENED: "Issue reopened successfully.",
    };

    setMessage(messages[status] || "Issue status updated.");

    await loadData();
  } catch (statusError) {
    console.error("Issue status update failed:", statusError);

    setError(
      statusError?.response?.data?.message ||
        "Unable to update this issue. Please try again."
    );
  }
}

  function logout() {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    window.location.href = "/";
  }

  const userName =
    user?.name ||
    user?.email ||
    "User";

  const roleName = isCitizen
    ? "Citizen"
    : isOfficer
      ? "Field Officer"
      : "Department Administrator";

  const pageTitle = isCitizen
    ? "Your civic issues"
    : isOfficer
      ? "Your work queue"
      : "Department overview";

  const pageDescription = isCitizen
    ? "Report local problems and follow their progress."
    : isOfficer
      ? "Review assigned reports and update work progress."
      : "Monitor civic reports and resolution progress.";

  if (!token || !roleId) {
    return (
      <div className="cc-dashboard cc-auth-warning">
        <section className="cc-panel cc-auth-panel">
          <div className="cc-logo">CC</div>
          <h1>Please sign in again</h1>
          <p>
            Your session or account details are missing.
          </p>

          <button
            className="cc-button cc-button-primary"
            onClick={logout}
          >
            Return to login
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="cc-dashboard">
      <header className="cc-topbar">
        <div className="cc-heading-group">
          <div className="cc-logo" aria-hidden="true">
            CC
          </div>

          <div>
            <p className="cc-eyebrow">CIVICCONNECT</p>
            <h1>{pageTitle}</h1>
            <p className="cc-page-description">
              {pageDescription}
            </p>
          </div>
        </div>

        <div className="cc-topbar-actions">
  <NotificationBell token={token} />

  <div
    className="cc-profile-wrap"
    ref={profileRef}
  >
          <button
            type="button"
            className="cc-profile-trigger"
            onClick={() =>
              setProfileOpen((open) => !open)
            }
            aria-haspopup="menu"
            aria-expanded={profileOpen}
          >
            <span className="cc-profile-copy">
              <span className="cc-profile-welcome">
                Welcome back,
              </span>
              <strong>{userName}</strong>
            </span>

            <span className="cc-avatar" aria-hidden="true">
              {String(userName).charAt(0).toUpperCase()}
            </span>

            <span
              className={`cc-caret${profileOpen ? " cc-caret-open" : ""}`}
              aria-hidden="true"
            >
              ▾
            </span>
          </button>

          {profileOpen && (
            <div className="cc-profile-menu" role="menu">
              <div className="cc-profile-menu-info">
                <strong>{userName}</strong>
                <span>{user?.email || ""}</span>
                <span className="cc-role-pill">
                  {roleName}
                </span>
              </div>

              <button
                type="button"
                className="cc-logout-action"
                role="menuitem"
                onClick={logout}
              >
                <span aria-hidden="true">↪</span> Log out
              </button>
            </div>
          )}
                </div>
      </div>
      </header>

      {message && (
        <div
          className="cc-alert cc-alert-success"
          role="status"
        >
          <span aria-hidden="true">✓</span> {message}
        </div>
      )}

      {error && (
        <div
          className="cc-alert cc-alert-error"
          role="alert"
        >
          <span aria-hidden="true">!</span> {error}
        </div>
      )}

      <section
        className="cc-stats-grid"
        aria-label="Issue report filters"
      >
        <button
          type="button"
          className={`cc-stat-card${
            activeView === "REPORTS" && activeFilter === "ALL"
              ? " cc-stat-active"
              : ""
          }`}
          onClick={() => openReports("ALL")}
          aria-pressed={
            activeView === "REPORTS" &&
            activeFilter === "ALL"
          }
        >
          <span className="cc-stat-topline">
            <span className="cc-stat-dot cc-dot-blue" />
            Total reports
          </span>

          <strong>{issues.length}</strong>

          <span className="cc-stat-hint">
            View all reports <span aria-hidden="true">→</span>
          </span>
        </button>

        <button
          type="button"
          className={`cc-stat-card${
            activeView === "REPORTS" &&
            activeFilter === "ONGOING"
              ? " cc-stat-active"
              : ""
          }`}
          onClick={() => openReports("ONGOING")}
          aria-pressed={
            activeView === "REPORTS" &&
            activeFilter === "ONGOING"
          }
        >
          <span className="cc-stat-topline">
            <span className="cc-stat-dot cc-dot-amber" />
            Ongoing
          </span>

          <strong>{ongoingIssues.length}</strong>

          <span className="cc-stat-hint">
            Reported, assigned or in progress
            <span aria-hidden="true">→</span>
          </span>
        </button>

        <button
          type="button"
          className={`cc-stat-card${
            activeView === "REPORTS" &&
            activeFilter === "COMPLETED"
              ? " cc-stat-active"
              : ""
          }`}
          onClick={() => openReports("COMPLETED")}
          aria-pressed={
            activeView === "REPORTS" &&
            activeFilter === "COMPLETED"
          }
        >
          <span className="cc-stat-topline">
            <span className="cc-stat-dot cc-dot-green" />
            Completed
          </span>

          <strong>{completedIssues.length}</strong>

          <span className="cc-stat-hint">
            Resolved and closed reports
            <span aria-hidden="true">→</span>
          </span>
        </button>
      </section>

      {isCitizen ? (
        <main className="cc-main-single">
          {activeView === "REPORT" ? (
            <section className="cc-panel cc-report-panel cc-report-panel-wide">
              <div className="cc-panel-heading">
                <div>
                  <p className="cc-eyebrow">NEW REPORT</p>
                  <h2>Report a civic issue</h2>
                  <p>
                    Give us enough detail to help route the issue correctly.
                  </p>
                </div>

                <span
                  className="cc-heading-icon"
                  aria-hidden="true"
                >
                  ＋
                </span>
              </div>

              {aiDraftApplied && (
                <div
                  className="cc-ai-draft-applied"
                  role="status"
                >
                  <span aria-hidden="true">✓</span>
                  AI suggestions applied. Review and edit the
                  fields as needed before submitting.
                </div>
              )}

              <form
                className="cc-report-form"
                onSubmit={submitIssue}
              >
                <div className="cc-field">
                  <label htmlFor="issue-title">
                    Title
                  </label>

                  <input
                    id="issue-title"
                    value={title}
                    onChange={(event) =>
                      setTitle(event.target.value)
                    }
                    placeholder="e.g. Large pothole on Main Road"
                    maxLength={160}
                    required
                  />
                </div>

                <div className="cc-field">
                  <label htmlFor="issue-description">
                    Description
                  </label>

                  <textarea
                    id="issue-description"
                    value={description}
                    onChange={(event) =>
                      setDescription(event.target.value)
                    }
                    placeholder="Describe what happened, where it is, and why it needs attention..."
                    rows={4}
                    required
                  />
                </div>

                <div className="cc-form-two-column">
                  <div className="cc-field">
                    <label id="issue-category-label">
                      Category
                    </label>

                    <div
                      className="cc-category-picker"
                      ref={categoryPickerRef}
                    >
                      <button
                        id="issue-category"
                        type="button"
                        className={`cc-category-trigger${
                          categoryOpen ? " is-open" : ""
                        }${
                          selectedCategory ? " has-selection" : ""
                        }`}
                        aria-labelledby="issue-category-label"
                        aria-haspopup="listbox"
                        aria-expanded={categoryOpen}
                        aria-required="true"
                        disabled={categories.length === 0}
                        onClick={() =>
                          setCategoryOpen((open) => !open)
                        }
                      >
                        {selectedCategoryPresentation ? (
                          <>
                            <span
                              className={`cc-category-icon cc-category-icon-${selectedCategoryPresentation.theme}`}
                            >
                              {selectedCategoryPresentation.icon}
                            </span>

                            <span className="cc-category-trigger-copy">
                              <span className="cc-category-trigger-title">
                                {selectedCategoryPresentation.label}
                              </span>
                              <span className="cc-category-trigger-description">
                                {selectedCategoryPresentation.description}
                              </span>
                            </span>
                          </>
                        ) : (
                          <>
                            <span className="cc-category-placeholder-icon">
                              ⌕
                            </span>

                            <span className="cc-category-trigger-copy">
                              <span className="cc-category-trigger-title">
                                Choose an issue type
                              </span>
                              <span className="cc-category-trigger-description">
                                Select the category that best matches the problem
                              </span>
                            </span>
                          </>
                        )}

                        <svg
                          className={`cc-category-chevron${
                            categoryOpen ? " is-open" : ""
                          }`}
                          width="17"
                          height="17"
                          viewBox="0 0 24 24"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="m6 9 6 6 6-6"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>

                      {categoryOpen && categories.length > 0 && (
                        <div
                          className="cc-category-menu"
                          role="listbox"
                          aria-labelledby="issue-category-label"
                        >
                          <div className="cc-category-menu-heading">
                            <strong>Choose a category</strong>
                            <span>
                              Pick the type of civic issue you're reporting.
                            </span>
                          </div>

                          {categories.map((category) => {
                            const presentation =
                              getCategoryPresentation(category);

                            const isSelected =
                              String(category.id) ===
                              String(categoryId);

                            return (
                              <button
                                key={category.id}
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                className={`cc-category-option${
                                  isSelected ? " is-selected" : ""
                                }`}
                                onClick={() => {
                                  setCategoryId(
                                    String(category.id)
                                  );
                                  setCategoryOpen(false);
                                  setError("");
                                }}
                              >
                                <span
                                  className={`cc-category-icon cc-category-icon-${presentation.theme}`}
                                >
                                  {presentation.icon}
                                </span>

                                <span className="cc-category-option-copy">
                                  <strong>
                                    {presentation.label}
                                  </strong>
                                  <small>
                                    {presentation.description}
                                  </small>
                                </span>

                                {isSelected && (
                                  <span
                                    className="cc-category-option-check"
                                    aria-hidden="true"
                                  >
                                    ✓
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {categories.length === 0 && !loadingData && (
                      <small className="cc-field-note">
                        Categories are unavailable. Use Refresh data or try again shortly.
                      </small>
                    )}
                  </div>

                  <div className="cc-field cc-severity-field">
                    <div className="cc-severity-label">
                      <label htmlFor="issue-severity">
                        Severity
                      </label>
                      <strong>{severity}/5</strong>
                    </div>

                    <input
                      id="issue-severity"
                      type="range"
                      min="1"
                      max="5"
                      step="1"
                      value={severity}
                      onChange={(event) =>
                        setSeverity(Number(event.target.value))
                      }
                    />

                    <div className="cc-range-labels">
                      <span>Low</span>
                      <span>Critical</span>
                    </div>
                  </div>
                </div>

                <div className="cc-field">
                  <label htmlFor="issue-address">
                    Address / landmark <span>(optional)</span>
                  </label>

                  <input
                    id="issue-address"
                    value={address}
                    onChange={(event) =>
                      setAddress(event.target.value)
                    }
                    placeholder="e.g. Near college entrance"
                    maxLength={240}
                  />
                </div>

                <div className="cc-field cc-photo-field">
                  <div className="cc-photo-field-heading">
                    <label>
                      Photo evidence <span>(optional)</span>
                    </label>
                    <small>
                      {selectedPhotos.length}/3 photos · 5 MB each
                    </small>
                  </div>

                  <p className="cc-photo-help">
                    Take a photo or choose one from your gallery.
                    Gemini can suggest a title, description, category
                    and severity; you review the draft before submitting.
                  </p>

                  <div className="cc-photo-source-actions">
                    <button
                      type="button"
                      className="cc-photo-source-button"
                      onClick={() => {
                        replaceFirstCameraPhotoRef.current = false;
                        cameraInputRef.current?.click();
                      }}
                      disabled={
                        submitting || selectedPhotos.length >= 3
                      }
                    >
                      <span aria-hidden="true">▣</span> Take a photo
                    </button>

                    <button
                      type="button"
                      className="cc-photo-source-button"
                      onClick={() =>
                        galleryInputRef.current?.click()
                      }
                      disabled={
                        submitting || selectedPhotos.length >= 3
                      }
                    >
                      <span aria-hidden="true">▧</span> Choose from gallery
                    </button>
                  </div>

                  <input
                    ref={cameraInputRef}
                    className="cc-photo-hidden-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    capture="environment"
                    onChange={(event) =>
                      handlePhotoSelection(event, "camera")
                    }
                    tabIndex={-1}
                    aria-hidden="true"
                  />

                  <input
                    ref={galleryInputRef}
                    className="cc-photo-hidden-input"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    multiple
                    onChange={(event) =>
                      handlePhotoSelection(event, "gallery")
                    }
                    tabIndex={-1}
                    aria-hidden="true"
                  />

                  {selectedPhotos.length > 0 && (
                    <div className="cc-photo-preview-grid">
                      {selectedPhotos.map((photo, index) => (
                        <div
                          className="cc-photo-preview-card"
                          key={`${photo.file.name}-${photo.file.lastModified}-${index}`}
                        >
                          <img
                            src={photo.previewUrl}
                            alt={`Selected evidence ${index + 1}`}
                          />

                          <div className="cc-photo-preview-footer">
                            <span title={photo.file.name}>
                              {photo.file.name}
                            </span>

                            <button
                              type="button"
                              onClick={() =>
                                removeSelectedPhoto(index)
                              }
                              disabled={submitting}
                              aria-label={`Remove ${photo.file.name}`}
                            >
                              Remove
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {selectedPhotos.length > 0 && (
                    <div className="cc-photo-tools">
                      <button
                        type="button"
                        className="cc-button cc-button-secondary cc-photo-clear"
                        onClick={clearSelectedPhotos}
                        disabled={submitting || analyzingImage}
                      >
                        Remove all photos
                      </button>

                      <button
                        type="button"
                        className="cc-button cc-button-primary cc-analyze-button"
                        onClick={analyzeSelectedPhoto}
                        disabled={analyzingImage || submitting}
                      >
                        {analyzingImage
                          ? "Analyzing photo…"
                          : "Analyze first photo with Gemini"}
                      </button>
                    </div>
                  )}

                  <small className="cc-photo-footnote">
                    Image analysis is optional. You can always complete the report manually.
                  </small>

                  {analysisError && (
                    <div
                      className="cc-analysis-error"
                      role="alert"
                    >
                      {analysisError}
                    </div>
                  )}

                  {imageAnalysis && (
                    <div
                      className="cc-image-analysis-result"
                      role="region"
                      aria-label="AI report draft"
                    >
                      <div className="cc-analysis-card-heading">
                        <span
                          className="cc-analysis-icon"
                          aria-hidden="true"
                        >
                          ✦
                        </span>

                        <div>
                          <p className="cc-analysis-result-label">
                            GEMINI'S SUGGESTED DRAFT
                          </p>
                          <h3>
                            {
                              getCategoryPresentation({
                                name:
                                  imageAnalysis.category ||
                                  imageAnalysis.suggested_category,
                              }).label
                            }
                          </h3>
                        </div>

                        {aiDraftApplied && (
                          <span className="cc-applied-pill">
                            Applied
                          </span>
                        )}
                      </div>

                      <p className="cc-analysis-summary">
                        {imageAnalysis.summary ||
                          imageAnalysis.suggested_description ||
                          imageAnalysis.description ||
                          "Gemini analyzed the selected photo."}
                      </p>

                      {imageAnalysis.visual_evidence && (
                        <p className="cc-analysis-evidence">
                          <strong>Visible evidence:</strong>{" "}
                          {imageAnalysis.visual_evidence}
                        </p>
                      )}

                      <div className="cc-analysis-suggestion-grid">
                        <div>
                          <span>Suggested title</span>
                          <strong>
                            {imageAnalysis.suggested_title ||
                              imageAnalysis.title ||
                              "Will be generated from the image summary"}
                          </strong>
                        </div>

                        <div>
                          <span>Suggested severity</span>
                          <strong>
                            {Math.min(
                              5,
                              Math.max(
                                1,
                                Number(
                                  imageAnalysis.suggested_severity ??
                                    imageAnalysis.severity ??
                                    3
                                )
                              )
                            )}
                            /5
                          </strong>
                        </div>
                      </div>

                      {imageAnalysis.is_civic_issue === false ? (
                        <p className="cc-analysis-warning">
                          No clear civic issue was identified.
                          Try another photo or fill in the form manually.
                        </p>
                      ) : (
                        <p className="cc-analysis-help">
                          Use the draft to fill all suggested fields at once.
                          You can then edit the title, description, category
                          and severity below.
                        </p>
                      )}

                      <div className="cc-analysis-actions">
                        <button
                          type="button"
                          className="cc-button cc-button-primary"
                          onClick={acceptImageSuggestion}
                          disabled={
                            imageAnalysis.is_civic_issue === false
                          }
                        >
                          Use all suggestions
                        </button>

                        <button
                          type="button"
                          className="cc-button cc-button-secondary"
                          onClick={chooseCategoryManually}
                        >
                          Choose category manually
                        </button>

                        <button
                          type="button"
                          className="cc-photo-source-button"
                          onClick={() => {
                            replaceFirstCameraPhotoRef.current = true;
                            cameraInputRef.current?.click();
                          }}
                        >
                          Retake photo
                        </button>

                        <button
                          type="button"
                          className="cc-photo-source-button"
                          onClick={() =>
                            galleryInputRef.current?.click()
                          }
                        >
                          Choose another photo
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className="cc-field">
                  <div className="cc-map-heading">
                    <label>Issue location</label>
                    <span>
                      {position
                        ? "Location selected"
                        : "Click the map to place a pin"}
                    </span>
                  </div>

                  <div className="cc-map-container">
                    <MapContainer
                      center={[12.9716, 77.5946]}
                      zoom={12}
                      scrollWheelZoom={false}
                      style={{
                        height: "260px",
                        width: "100%",
                      }}
                    >
                      <TileLayer
                        attribution="&copy; OpenStreetMap contributors"
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                      />

                      <LocationPicker
                        position={position}
                        setPosition={setPosition}
                      />
                    </MapContainer>
                  </div>

                  {position && (
                    <div className="cc-selected-location">
                      <span aria-hidden="true">●</span>
                      Selected: {position[0].toFixed(5)},{" "}
                      {position[1].toFixed(5)}

                      <button
                        type="button"
                        onClick={() => setPosition(null)}
                      >
                        Clear
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  className="cc-button cc-button-primary cc-submit-button"
                  disabled={
                    submitting ||
                    loadingData ||
                    categories.length === 0
                  }
                >
                  {submitting
                    ? "Submitting report…"
                    : "Submit report"}

                  {!submitting && (
                    <span aria-hidden="true">→</span>
                  )}
                </button>

                <p className="cc-form-footnote">
                  Your report will be reviewed and routed to the responsible department.
                </p>
              </form>
            </section>
          ) : (
            <section
              className="cc-panel cc-reports-panel"
              id="reports-section"
            >
              <div className="cc-panel-heading cc-reports-heading">
                <div>
                  <p className="cc-eyebrow">TRACKING</p>
                  <h2>
                    {filterHeading(activeFilter, isCitizen)}
                  </h2>
                  <p>
                    Choose a summary card above to filter these reports.
                  </p>
                </div>

                <div className="cc-reports-header-actions">
                  <button
                    type="button"
                    className="cc-button cc-button-secondary cc-new-report-button"
                    onClick={openReportForm}
                  >
                    <span aria-hidden="true">＋</span> New report
                  </button>

                  <button
                    type="button"
                    className="cc-refresh-button"
                    onClick={loadData}
                    disabled={loadingData}
                    title="Refresh reports"
                  >
                    <span aria-hidden="true">↻</span>{" "}
                    {loadingData ? "Refreshing" : "Refresh"}
                  </button>
                </div>
              </div>

              <IssueList
  issues={filteredIssues}
  loading={loadingData}
  filter={activeFilter}
  token={token}
  officerView={false}
  citizenView={true}
  adminView={false}
  onRefresh={loadData}
  onStatusChange={updateStatus}
/>
            </section>
          )}
        </main>
      ) : (
        <main className="cc-main-single">
          {!isOfficer && (
  <>
    <SlaEscalationPanel token={token} />
    <DuplicateReviewPanel token={token} />
  </>
)}
          <section
            className="cc-panel cc-reports-panel"
            id="reports-section"
          >
            <div className="cc-panel-heading cc-reports-heading">
              <div>
                <p className="cc-eyebrow">
                  {isOfficer
                    ? "ASSIGNED WORK"
                    : "DEPARTMENT TRACKING"}
                </p>

                <h2>
                  {filterHeading(activeFilter, false, isOfficer)}
                </h2>

                <p>
                  {isOfficer
                    ? "Update the status as you work through each report."
                    : "Review the issues currently visible to your department."}
                </p>
              </div>

              <button
                type="button"
                className="cc-refresh-button"
                onClick={loadData}
                disabled={loadingData}
                title="Refresh reports"
              >
                <span aria-hidden="true">↻</span>{" "}
                {loadingData ? "Refreshing" : "Refresh"}
              </button>
            </div>

            <IssueList
  issues={filteredIssues}
  loading={loadingData}
  filter={activeFilter}
  officerView={isOfficer}
  citizenView={false}
  adminView={!isOfficer}
  onRefresh={loadData}
  token={token}
  onStatusChange={updateStatus}
/>
          </section>
        </main>
      )}

      <footer className="cc-footer">
        CivicConnect <span>·</span> Report local issues. Track real progress.
      </footer>
    </div>
  );
}

function SlaEscalationPanel({ token }) {
  const [escalations, setEscalations] = useState([]);
  const [summary, setSummary] = useState({
    total: 0,
    responseOverdue: 0,
    resolutionOverdue: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadEscalations = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const response = await api.get("/issues/escalations", {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      const payload = response?.data;

      setEscalations(
        Array.isArray(payload?.data) ? payload.data : []
      );

      setSummary(
        payload?.summary || {
          total: 0,
          responseOverdue: 0,
          resolutionOverdue: 0,
        }
      );
    } catch (requestError) {
      console.error("SLA escalation loading failed:", requestError);

      setError(
        requestError?.response?.data?.message ||
          "Unable to load SLA escalation information."
      );
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadEscalations();
  }, [loadEscalations]);

  function formatDate(value) {
    if (!value) return "Not available";

    const date = new Date(value);

    return Number.isNaN(date.getTime())
      ? "Not available"
      : date.toLocaleString();
  }

  return (
    <section className="cc-panel cc-sla-panel">
      <div className="cc-panel-heading cc-reports-heading">
        <div>
          <p className="cc-eyebrow">ACCOUNTABILITY & MONITORING</p>
          <h2>SLA overview</h2>
          <p>
            Monitor overdue civic issues and escalations requiring
            administrative attention.
          </p>
        </div>

        <button
          type="button"
          className="cc-refresh-button"
          onClick={loadEscalations}
          disabled={loading}
        >
          <span aria-hidden="true">↻</span>
          {loading ? "Refreshing" : "Refresh"}
        </button>
      </div>

      <div className="cc-sla-summary">
        <div className="cc-sla-summary-card">
          <span>Total escalations</span>
          <strong>{summary.total}</strong>
        </div>

        <div className="cc-sla-summary-card">
          <span>Response overdue</span>
          <strong>{summary.responseOverdue}</strong>
        </div>

        <div className="cc-sla-summary-card">
          <span>Resolution overdue</span>
          <strong>{summary.resolutionOverdue}</strong>
        </div>
      </div>

      <div className="cc-sla-list-heading">
        <div>
          <h3>Recent escalations</h3>
          <p>Issues that have exceeded their defined service deadlines.</p>
        </div>
      </div>

      {error ? (
        <div className="cc-sla-error" role="alert">
          {error}
        </div>
      ) : loading && escalations.length === 0 ? (
        <div className="cc-empty-state">
          <span className="cc-empty-symbol cc-loading-symbol">↻</span>
          <h3>Loading escalations</h3>
          <p>Retrieving the latest SLA records.</p>
        </div>
      ) : escalations.length === 0 ? (
        <div className="cc-empty-state">
          <span className="cc-empty-symbol">✓</span>
          <h3>No escalations</h3>
          <p>There are no SLA breaches requiring attention.</p>
        </div>
      ) : (
        <div className="cc-sla-list">
          {escalations.slice(0, 8).map((item) => {
            const isResponse =
              item.escalation_type === "RESPONSE_OVERDUE";

            return (
              <article
                className="cc-sla-item"
                key={item.escalation_id}
              >
                <div className="cc-sla-item-top">
                  <div>
                    <span className="cc-sla-issue-id">
                      ISSUE #{item.issue_id}
                    </span>

                    <h4>{item.title || "Untitled issue"}</h4>
                  </div>

                  <span
                    className={`cc-sla-type ${
                      isResponse
                        ? "cc-sla-response"
                        : "cc-sla-resolution"
                    }`}
                  >
                    {isResponse
                      ? "Response overdue"
                      : "Resolution overdue"}
                  </span>
                </div>

                <p className="cc-sla-message">
                  {item.message}
                </p>

                <div className="cc-sla-meta">
                  <span>
                    Priority: <strong>{item.priority || "Pending"}</strong>
                  </span>

                  <span>
                    Status: <strong>{String(item.status || "").replaceAll("_", " ")}</strong>
                  </span>

                  <span>
                    Officer: <strong>{item.officer_name || "Unassigned"}</strong>
                  </span>

                  {item.department_name && (
                    <span>
                      Department: <strong>{item.department_name}</strong>
                    </span>
                  )}

                  <span>
                    Escalated: <strong>{formatDate(item.triggered_at)}</strong>
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {escalations.length > 8 && (
        <p className="cc-sla-footnote">
          Showing the 8 most recent escalations out of {summary.total}.
        </p>
      )}
    </section>
  );
}

function DuplicateReviewPanel({ token }) {
  const [candidates, setCandidates] = useState([]);
  const [activeStatus, setActiveStatus] = useState("PENDING");
  const [reviewNotes, setReviewNotes] = useState({});
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const loadCandidates = useCallback(async () => {
    setLoading(true);
    setError("");

    try {
      const response = await api.get("/issues/duplicates", {
        params: {
          status: activeStatus,
          limit: 50,
        },
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      setCandidates(
        Array.isArray(response?.data?.data)
          ? response.data.data
          : []
      );
    } catch (requestError) {
      console.error(
        "Duplicate candidates loading failed:",
        requestError
      );

      setError(
        requestError?.response?.data?.message ||
          "Unable to load duplicate candidates."
      );
    } finally {
      setLoading(false);
    }
  }, [token, activeStatus]);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  async function reviewCandidate(candidateId, decision) {
    const action = decision === "CONFIRMED"
      ? "confirm this issue as a duplicate"
      : "reject this duplicate suggestion";

    if (!window.confirm(`Are you sure you want to ${action}?`)) {
      return;
    }

    setSavingId(candidateId);
    setError("");
    setMessage("");

    try {
      await api.patch(
        `/issues/duplicates/${candidateId}/review`,
        {
          decision,
          reviewNotes: reviewNotes[candidateId] || "",
        },
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      setMessage(
        decision === "CONFIRMED"
          ? "Duplicate confirmed successfully."
          : "Duplicate suggestion rejected."
      );

      await loadCandidates();
    } catch (requestError) {
      console.error(
        "Duplicate review failed:",
        requestError
      );

      setError(
        requestError?.response?.data?.message ||
          "Unable to complete the duplicate review."
      );
    } finally {
      setSavingId(null);
    }
  }

  function formatDate(value) {
    if (!value) return "Date unavailable";

    const date = new Date(value);

    return Number.isNaN(date.getTime())
      ? "Date unavailable"
      : date.toLocaleString();
  }

  function formatScore(value) {
    const score = Number(value);

    return Number.isFinite(score)
      ? `${(score * 100).toFixed(1)}%`
      : "Unavailable";
  }

  return (
    <section className="cc-panel cc-duplicate-panel">
      <div className="cc-panel-heading cc-reports-heading">
        <div>
          <p className="cc-eyebrow">
            AI-ASSISTED ISSUE REVIEW
          </p>

          <h2>Duplicate issue review</h2>

          <p>
            Review similar reports identified by the AI system
            before confirming or rejecting them.
          </p>
        </div>

        <button
          type="button"
          className="cc-refresh-button"
          onClick={loadCandidates}
          disabled={loading}
        >
          ↻ {loading ? "Refreshing" : "Refresh"}
        </button>
      </div>

      <div className="cc-duplicate-tabs">
        {["PENDING", "CONFIRMED", "REJECTED"].map((status) => (
          <button
            type="button"
            key={status}
            className={`cc-duplicate-tab${
              activeStatus === status ? " is-active" : ""
            }`}
            onClick={() => {
              setActiveStatus(status);
              setMessage("");
            }}
            aria-pressed={activeStatus === status}
          >
            {formatStatusLabel(status)}
          </button>
        ))}
      </div>

      {message && (
        <div className="cc-duplicate-success" role="status">
          ✓ {message}
        </div>
      )}

      {error && (
        <div className="cc-duplicate-error" role="alert">
          {error}
        </div>
      )}

      {loading ? (
        <div className="cc-empty-state">
          Loading duplicate candidates...
        </div>
      ) : candidates.length === 0 ? (
        <div className="cc-empty-state">
          <span className="cc-empty-symbol">✓</span>

          <h3>
            {activeStatus === "PENDING"
              ? "No pending duplicates"
              : `No ${activeStatus.toLowerCase()} candidates`}
          </h3>

          <p>
            {activeStatus === "PENDING"
              ? "There are no AI-detected duplicate suggestions awaiting review."
              : "There are no records in this review category."}
          </p>
        </div>
      ) : (
        <div className="cc-duplicate-list">
          {candidates.map((item) => (
            <article
              className="cc-duplicate-card"
              key={item.id}
            >
              <div className="cc-duplicate-card-heading">
                <div>
                  <span className="cc-duplicate-reference">
                    REVIEW #{item.id}
                  </span>

                  <h3>Potential duplicate detected</h3>
                </div>

                <span className="cc-duplicate-score">
                  {formatScore(item.similarity_score)} match
                </span>
              </div>

              <div className="cc-duplicate-comparison">
                <div className="cc-duplicate-report">
                  <span className="cc-duplicate-label">
                    NEW REPORT · #{item.issue_id}
                  </span>

                  <h4>{item.issue_title}</h4>

                  <p>{item.issue_description}</p>

                  <small>
                    Status: {formatStatusLabel(item.issue_status)}
                  </small>

                  {item.category_name && (
                    <small>
                      Category: {formatStatusLabel(item.category_name)}
                    </small>
                  )}
                </div>

                <div className="cc-duplicate-vs">
                  VS
                </div>

                <div className="cc-duplicate-report">
                  <span className="cc-duplicate-label">
                    POSSIBLE MATCH · #{item.candidate_issue_id}
                  </span>

                  <h4>{item.candidate_title}</h4>

                  <p>{item.candidate_description}</p>

                  <small>
                    Status: {formatStatusLabel(item.candidate_status)}
                  </small>

                  <small>
                    Reported: {formatDate(item.candidate_created_at)}
                  </small>
                </div>
              </div>

              <div className="cc-duplicate-meta">
                Detected: {formatDate(item.created_at)}
              </div>

              {activeStatus === "PENDING" ? (
                <>
                  <div className="cc-duplicate-notes">
                    <label htmlFor={`duplicate-notes-${item.id}`}>
                      Review notes (optional)
                    </label>

                    <textarea
                      id={`duplicate-notes-${item.id}`}
                      rows={2}
                      maxLength={1000}
                      placeholder="Explain the reason for your decision..."
                      value={reviewNotes[item.id] || ""}
                      onChange={(event) =>
                        setReviewNotes((current) => ({
                          ...current,
                          [item.id]: event.target.value,
                        }))
                      }
                    />
                  </div>

                  <div className="cc-duplicate-actions">
                    <button
                      type="button"
                      className="cc-button cc-button-primary"
                      disabled={savingId !== null}
                      onClick={() =>
                        reviewCandidate(item.id, "CONFIRMED")
                      }
                    >
                      {savingId === item.id
                        ? "Processing..."
                        : "Confirm duplicate"}
                    </button>

                    <button
                      type="button"
                      className="cc-button cc-button-secondary"
                      disabled={savingId !== null}
                      onClick={() =>
                        reviewCandidate(item.id, "REJECTED")
                      }
                    >
                      Reject suggestion
                    </button>
                  </div>
                </>
              ) : (
                <div className="cc-duplicate-reviewed">
                  <strong>
                    {activeStatus === "CONFIRMED"
                      ? "Duplicate confirmed"
                      : "Suggestion rejected"}
                  </strong>

                  {item.review_notes && (
                    <p>{item.review_notes}</p>
                  )}

                  <small>
                    Reviewed: {formatDate(item.reviewed_at)}
                  </small>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function formatStatusLabel(value) {
  return String(value || "")
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}
function NotificationBell({ token }) {
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  const notificationRef = useRef(null);

  const loadNotifications = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError("");

    try {
      const response = await api.get("/issues/notifications", {
        params: { limit: 8 },
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      const payload = response?.data;

      setNotifications(
        Array.isArray(payload?.data) ? payload.data : []
      );

      setUnreadCount(Number(payload?.unreadCount) || 0);
    } catch (requestError) {
      console.error("Notification loading failed:", requestError);

      setError(
        requestError?.response?.data?.message ||
        "Unable to load notifications."
      );
    } finally {
      if (!silent) setLoading(false);
    }
  }, [token]);

  // Initial load and real-time notification connection.
useEffect(() => {
  void loadNotifications();

  if (!token) return;

  const socketUrl =
    import.meta.env.VITE_SOCKET_URL || "http://localhost:5000";

  const socket = io(socketUrl, {
    auth: { token },
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  });

  socket.on("connect", () => {
    console.log("[Notifications] Realtime connection established.");
    void loadNotifications(true);
  });

  socket.on("notification:new", (notification) => {
    if (!notification?.id) return;

    setNotifications((current) => {
      const exists = current.some(
        (item) => String(item.id) === String(notification.id)
      );

      if (exists) return current;

      return [notification, ...current].slice(0, 8);
    });

    // Synchronize the unread count with the database.
    void loadNotifications(true);
  });

  socket.on("connect_error", (error) => {
    console.warn(
      "[Notifications] Socket connection error:",
      error.message
    );
  });

  return () => {
    socket.off("connect");
    socket.off("notification:new");
    socket.off("connect_error");
    socket.disconnect();
  };
}, [token, loadNotifications]);

  async function markAsRead(notificationId) {
    const selected = notifications.find(
      (item) => String(item.id) === String(notificationId)
    );

    if (!selected || selected.is_read) return;

    try {
      await api.patch(
        `/issues/notifications/${notificationId}/read`,
        {},
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      setNotifications((current) =>
        current.map((item) =>
          String(item.id) === String(notificationId)
            ? { ...item, is_read: true }
            : item
        )
      );

      setUnreadCount((count) => Math.max(0, count - 1));
    } catch (requestError) {
      console.error("Mark notification as read failed:", requestError);

      setError("Could not update this notification.");
    }
  }

  async function markAllAsRead() {
    if (unreadCount === 0) return;

    try {
      await api.patch(
        "/issues/notifications/read-all",
        {},
        {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      setNotifications((current) =>
        current.map((item) => ({
          ...item,
          is_read: true,
        }))
      );

      setUnreadCount(0);
      setError("");
    } catch (requestError) {
      console.error("Mark all notifications as read failed:", requestError);

      setError("Could not mark all notifications as read.");
    }
  }

  function formatNotificationDate(value) {
    if (!value) return "";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "";

    return date.toLocaleString([], {
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  function getNotificationIcon(type) {
    const icons = {
      ISSUE_CREATED: "📋",
      ISSUE_ROUTED: "🏢",
      ISSUE_ASSIGNED: "👷",
      STATUS_UPDATE: "🔄",
      ISSUE_RESOLVED: "✅",
      SLA_ESCALATION: "⚠️",
    };

    return icons[type] || "🔔";
  }

  return (
    <div className="cc-notification-wrap" ref={notificationRef}>
      <button
        type="button"
        className={`cc-notification-trigger${open ? " is-open" : ""}`}
        onClick={() => setOpen((current) => !current)}
        aria-label={`Notifications, ${unreadCount} unread`}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <span aria-hidden="true">🔔</span>

        {unreadCount > 0 && (
          <span className="cc-notification-count">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <section
          className="cc-notification-dropdown"
          role="dialog"
          aria-label="Notifications"
        >
          <div className="cc-notification-header">
            <div>
              <h3>Notifications</h3>
              <p>
                {unreadCount > 0
                  ? `${unreadCount} unread notification${unreadCount === 1 ? "" : "s"}`
                  : "You're all caught up"}
              </p>
            </div>

            <button
              type="button"
              className="cc-notification-refresh"
              onClick={() => loadNotifications()}
              disabled={loading}
              aria-label="Refresh notifications"
              title="Refresh notifications"
            >
              ↻
            </button>
          </div>

          {unreadCount > 0 && (
            <button
              type="button"
              className="cc-notification-read-all"
              onClick={markAllAsRead}
            >
              Mark all as read
            </button>
          )}

          {error && (
            <p className="cc-notification-error" role="alert">
              {error}
            </p>
          )}

          {loading && notifications.length === 0 ? (
            <div className="cc-notification-empty">
              Loading notifications...
            </div>
          ) : notifications.length === 0 ? (
            <div className="cc-notification-empty">
              <span aria-hidden="true">🔔</span>
              <strong>No notifications yet</strong>
              <p>Updates about your civic issues will appear here.</p>
            </div>
          ) : (
            <div className="cc-notification-list">
              {notifications.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className={`cc-notification-item${
                    item.is_read ? " is-read" : " is-unread"
                  }`}
                  onClick={() => markAsRead(item.id)}
                >
                  <span className="cc-notification-icon">
                    {getNotificationIcon(item.type)}
                  </span>

                  <span className="cc-notification-copy">
                    <strong>
                      {item.title || "CivicConnect update"}
                    </strong>

                    <span className="cc-notification-message">
                      {item.message}
                    </span>

                    <small>
                      {formatNotificationDate(item.created_at)}
                    </small>
                  </span>

                  {!item.is_read && (
                    <span
                      className="cc-notification-unread-dot"
                      aria-label="Unread"
                    />
                  )}
                </button>
              ))}
            </div>
          )}

          <div className="cc-notification-footer">
            New updates appear here instantly.
          </div>
        </section>
      )}
    </div>
  );
}

function filterHeading(filter, isCitizen, isOfficer = false) {

  if (filter === "ONGOING") {
    return isOfficer ? "Ongoing assigned work" : "Ongoing reports";
  }

  if (filter === "COMPLETED") {
    return "Completed reports";
  }

  if (isOfficer) {
    return "My queue";
  }

  return isCitizen ? "Your reports" : "Department reports";
}

function ResolutionEvidenceUploader({
  issueId,
  token,
  onUploaded
}) {
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  function handleSelection(event) {
    const selected = Array.from(event.target.files || []);
    event.target.value = "";

    if (selected.length === 0) return;

    if (selected.length > 3) {
      setError("Choose a maximum of 3 photos.");
      return;
    }

    const validTypes = [
      "image/jpeg",
      "image/png",
      "image/webp"
    ];

    if (selected.some(file => !validTypes.includes(file.type))) {
      setError("Only JPG, PNG and WebP images are allowed.");
      return;
    }

    if (selected.some(file => file.size > 5 * 1024 * 1024)) {
      setError("Each photo must be 5 MB or smaller.");
      return;
    }

    setFiles(selected);
    setError("");
    setSuccess("");
  }

  async function uploadEvidence() {
    if (!files.length) {
      setError("Choose resolution photos first.");
      return;
    }

    setUploading(true);
    setError("");
    setSuccess("");

    try {
      const formData = new FormData();

      files.forEach(file => {
        formData.append("photos", file);
      });

      await api.post(
        `/issues/${issueId}/resolution-evidence`,
        formData,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "multipart/form-data"
          }
        }
      );

      setFiles([]);
      setSuccess("Resolution evidence uploaded successfully.");

      if (onUploaded) {
        await onUploaded();
      }

    } catch (uploadError) {
      console.error("Evidence upload failed:", uploadError);

      setError(
        uploadError?.response?.data?.message ||
        "Unable to upload resolution evidence."
      );

    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="cc-resolution-evidence">
      <strong>Resolution evidence</strong>

      <p>
        Upload photos showing the completed civic work.
      </p>

      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        onChange={handleSelection}
        disabled={uploading}
      />

      {files.length > 0 && (
        <div>
          {files.map((file, index) => (
            <p key={`${file.name}-${index}`}>
              {file.name}
            </p>
          ))}
        </div>
      )}

      {files.length > 0 && (
        <button
          type="button"
          className="cc-button cc-button-secondary"
          onClick={uploadEvidence}
          disabled={uploading}
        >
          {uploading ? "Uploading..." : "Upload evidence"}
        </button>
      )}

      {error && (
        <p role="alert">{error}</p>
      )}

      {success && (
        <p role="status">{success}</p>
      )}
    </div>
  );
}


function IssueList({
  issues,
  loading,
  filter,
  officerView,
  citizenView = false,
  adminView = false,
  onStatusChange,
  onRefresh,
  token,
}) {
  if (loading && issues.length === 0) {
    return (
      <div className="cc-empty-state">
        <span
          className="cc-empty-symbol cc-loading-symbol"
          aria-hidden="true"
        >
          ↻
        </span>

        <h3>Loading reports</h3>
        <p>Fetching the latest issues from the server.</p>
      </div>
    );
  }

  if (!issues.length) {
    const emptyCopy =
      filter === "ONGOING"
        ? "There are no ongoing reports right now."
        : filter === "COMPLETED"
          ? "No completed reports to show yet."
          : "There are no reports to display right now.";

    return (
      <div className="cc-empty-state">
        <span
          className="cc-empty-symbol"
          aria-hidden="true"
        >
          ✓
        </span>

        <h3>Nothing to show here</h3>
        <p>{emptyCopy}</p>
      </div>
    );
  }

  return (
    <div className="cc-issue-list">
      {issues.map((issue) => {
        const status = normalizedStatus(issue);
        const statusClass = status
          .toLowerCase()
          .replaceAll("_", "-");

        const issueId = issue.id ?? issue.issue_id;

        const canStart =
  officerView && status === "ASSIGNED";

const canResolve =
  officerView && status === "IN_PROGRESS";
const hasResolutionEvidence =
    Array.isArray(issue.attachments) &&
    issue.attachments.some(
        (attachment) =>
            attachment.attachment_type === "RESOLUTION"
    );

const canVerify =
  (citizenView || adminView) &&
  status === "RESOLVED";

const canClose =
  adminView && status === "VERIFIED";

const canReopen =
  (citizenView || adminView) &&
  ["RESOLVED", "VERIFIED", "CLOSED"].includes(status);

        return (
          <article
            className="cc-issue-card"
            key={issueId}
          >
            <div className="cc-issue-card-main">
              <div className="cc-issue-title-row">
                <h3>
                  {issue.title || "Untitled issue"}
                </h3>

                <span
                  className={`cc-status-badge cc-status-${statusClass}`}
                >
                  {status.replaceAll("_", " ")}
                </span>
              </div>

              <p className="cc-issue-description">
                {issue.description || "No description provided."}
              </p>

              {Array.isArray(issue.attachments) &&
                issue.attachments.length > 0 && (
                  <div
                    className="cc-issue-photo-strip"
                    aria-label="Attached issue photos"
                  >
                    {issue.attachments.map((photo) =>
                      photo.previewUrl ? (
                        <a
                          className="cc-issue-photo-link"
                          key={photo.id}
                          href={photo.previewUrl}
                          target="_blank"
                          rel="noreferrer"
                          title={
                            photo.original_name ||
                            "View attached photo"
                          }
                        >
                          <img
                            src={photo.previewUrl}
                            alt={`Evidence for ${
                              issue.title || "civic issue"
                            }`}
                            loading="lazy"
                          />

                          <span>
  {photo.attachment_type === "RESOLUTION"
    ? "View resolution evidence"
    : "View report photo"}
</span>
                        </a>
                      ) : (
                        <span
                          className="cc-issue-photo-unavailable"
                          key={photo.id}
                        >
                          Photo unavailable
                        </span>
                      )
                    )}
                  </div>
                )}

              <div className="cc-issue-meta">
                <span className="cc-category-label">
                  {issue.category_name ||
                    issue.category ||
                    "Uncategorized"}
                </span>

                <span>
                  Priority:{" "}
                  <strong>
                    {issue.priority || "Pending"}
                  </strong>
                </span>

                {issue.address && (
                  <span className="cc-issue-address">
                    <span aria-hidden="true">⌖</span>{" "}
                    {issue.address}
                  </span>
                )}
                <IssueHistory
  issueId={issueId}
  token={token}
/>
              </div>
            </div>

            
{(canStart || canResolve || canVerify || canClose || canReopen) && (
  <div className="cc-issue-actions">

    {canStart && (
      <button
        type="button"
        className="cc-button cc-button-secondary"
        onClick={() => onStatusChange(issueId, "IN_PROGRESS")}
      >
        Start work →
      </button>
    )}

    {canResolve && (
  <div className="cc-resolution-action-group">

    <ResolutionEvidenceUploader
      issueId={issueId}
      token={token}
      onUploaded={onRefresh}
    />

    <button
      type="button"
      className="cc-button cc-button-primary"
      disabled={!hasResolutionEvidence}
      onClick={() => onStatusChange(issueId, "RESOLVED")}
    >
      Mark resolved ✓
    </button>

    {!hasResolutionEvidence && (
      <small>
        Upload at least one resolution photo to enable completion.
      </small>
    )}

  </div>
)}

    {canVerify && (
      <button
        type="button"
        className="cc-button cc-button-primary"
        onClick={() => {
          const reason = window.prompt(
            "Share your feedback about the resolution (optional):"
          );

          if (reason === null) return;

          onStatusChange(issueId, "VERIFIED", reason);
        }}
      >
        Verify resolution ✓
      </button>
    )}

    {canClose && (
      <button
        type="button"
        className="cc-button cc-button-primary"
        onClick={() => onStatusChange(issueId, "CLOSED")}
      >
        Close issue
      </button>
    )}

    {canReopen && (
      <button
        type="button"
        className="cc-button cc-button-secondary"
        onClick={() => {
          const reason = window.prompt(
            "Why does this issue need to be reopened?"
          );

          if (reason === null || !reason.trim()) return;

          onStatusChange(issueId, "REOPENED", reason);
        }}
      >
        Reopen issue ↻
      </button>
    )}

  </div>
)}
          </article>
        );
      })}
    </div>
  );
}

function IssueHistory({ issueId, token }) {
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;

    let active = true;

    async function loadHistory() {
      setLoading(true);
      setError("");

      try {
        const response = await api.get(
          `/issues/${issueId}/history`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          }
        );

        const rows = Array.isArray(response?.data?.data)
          ? response.data.data
          : [];

        if (active) {
          setHistory(rows);
        }
      } catch (requestError) {
        console.error(
          "Issue history loading failed:",
          requestError
        );

        if (active) {
          setError(
            requestError?.response?.data?.message ||
              "Unable to load issue history."
          );
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    void loadHistory();

    return () => {
      active = false;
    };
  }, [open, issueId, token]);

  function formatStatus(value) {
    return String(value || "")
      .replaceAll("_", " ")
      .toLowerCase()
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function formatDate(value) {
    if (!value) return "Date unavailable";

    const date = new Date(value);

    return Number.isNaN(date.getTime())
      ? "Date unavailable"
      : date.toLocaleString();
  }

  return (
    <div className="cc-issue-history-wrap">
      <button
        type="button"
        className="cc-issue-history-toggle"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
      >
        <span>
          <span aria-hidden="true">◷</span>
          View status timeline
        </span>

        <span aria-hidden="true">
          {open ? "−" : "+"}
        </span>
      </button>

      {open && (
        <div className="cc-issue-history">
          {loading ? (
            <p className="cc-history-message">
              Loading status history...
            </p>
          ) : error ? (
            <p
              className="cc-history-error"
              role="alert"
            >
              {error}
            </p>
          ) : history.length === 0 ? (
            <p className="cc-history-message">
              No status history is available yet.
            </p>
          ) : (
            <ol className="cc-history-timeline">
              {history.map((item) => (
                <li key={item.id}>
                  <span
                    className="cc-history-dot"
                    aria-hidden="true"
                  />

                  <div className="cc-history-content">
                    <strong>
                      {item.from_status
                        ? `${formatStatus(item.from_status)} → ${formatStatus(item.to_status)}`
                        : `Issue ${formatStatus(item.to_status)}`}
                    </strong>

                    {item.reason && (
                      <p>{item.reason}</p>
                    )}

                    <small>
                      {item.changed_by || "System"}
                      {" · "}
                      {formatDate(item.changed_at)}
                    </small>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}

export default Dashboard;