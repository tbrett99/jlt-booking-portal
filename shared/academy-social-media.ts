/** Confirmed course identity; titles are editable and never confer access. */
export const SOCIAL_MEDIA_ACADEMY_COURSE_ID = 3;

type SocialMediaAcademyCourse = {
  id: number;
  status: string;
  isCoreAcademy?: boolean;
  isAcceleratorJourney?: boolean;
  isFirstClassTraining?: boolean;
};

export function isPublishedSocialMediaAcademy(
  course: SocialMediaAcademyCourse | null | undefined,
): boolean {
  return course?.id === SOCIAL_MEDIA_ACADEMY_COURSE_ID
    && course.status === "published"
    && course.isCoreAcademy === false
    && course.isAcceleratorJourney === false
    && course.isFirstClassTraining === false;
}

export function isCurrentAcademyAgent(
  user: { role: string; isActive: boolean; portalStatus: string } | null | undefined,
): boolean {
  return user?.role === "agent"
    && user.isActive === true
    && (user.portalStatus === "active" || user.portalStatus === "onboarding");
}
