import { useEffect, useState, useMemo } from 'react'
import { SURFACE_CARD_CLASSNAME } from '@/constants/surfaceCard.constant'
import { useNavigate, useParams } from 'react-router-dom'
import { Card, Button, Dialog, Progress, Spinner, toast, Notification } from '@/components/ui'
import Container from '@/components/shared/Container'
import PerformanceChart from './PerformanceChart'
import AddTeamMemberContent from './components/AddTeamMemberContent'
import TeamMembersTable from './components/TeamMembersTable'
import MemberDetailDrawer from './components/MemberDetailDrawer'
import TeamScenariosSection from './components/TeamScenariosSection'
import { allSalesReps } from './mockTeamData'
import { HiArrowLeft } from 'react-icons/hi'
import { TbUserPlus, TbUsers } from 'react-icons/tb'
import { injectReducer } from '@/store'
import store from '@/store'
import { apiDeleteTeamMember } from '@/services/TeamService'
import teamsReducer, {
    fetchTeamPerformance,
    removeTeamMemberLocally,
} from '@/store/slices/teams'
import companyMembersReducer from '@/views/sales/members/store'
import { useAppSelector, useAppDispatch } from '@/store/hook'
import { syncAfterTeamMemberChange } from '@/utils/syncMemberAssignmentStores'
import dayjs from 'dayjs'

injectReducer('teams', teamsReducer)
injectReducer('companyMembers', companyMembersReducer)

type TeamMember = {
    id: string
    name: string
    email: string
    score: number
    sessions: number
    img?: string
    performance_by_mode?: {
        mode_name: string
        session_count: number
        average_overall_score: number | null
        average_relationship_building?: number | null
        average_communication_excellence?: number | null
        average_objection_handling_and_value_selling?: number | null
        average_negotiation?: number | null
        average_qualifying_lead?: number | null
        average_needs_discovery?: number | null
        average_solution_matching?: number | null
        average_cross_selling?: number | null
        average_sales_closing?: number | null
    }[]
}

type Member = {
    id: string
    name: string
    email: string
    img?: string
}

const TeamDetail = () => {
    const dispatch = useAppDispatch()
    const navigate = useNavigate()
    const { id } = useParams<{ id: string }>()
    const [dialogOpen, setDialogOpen] = useState(false)
    const [memberDrawerOpen, setMemberDrawerOpen] = useState(false)
    const [selectedMember, setSelectedMember] = useState<TeamMember | null>(null)
    const [currentPage, setCurrentPage] = useState(1)
    const [pageSize, setPageSize] = useState(10)
    const [sortConfig, setSortConfig] = useState<{ key: string; order: 'asc' | 'desc' | '' }>({ key: '', order: '' })
    const [removingMemberId, setRemovingMemberId] = useState<string | null>(null)

    const {
        teamPerformance,
        performanceLoading,
    } = useAppSelector(
        (state) =>
            state.teams?.data ?? {
                teamsData: [],
                teamsLoading: false,
                initialized: false,
                teamPerformance: {},
                teamMembersPerformance: {},
                performanceLoading: false,
                error: null,
                notification: null,
            }
    )

    const data = id ? teamPerformance[id] : null
    const isLoading = performanceLoading && !data

    useEffect(() => {
        if (id) {
            dispatch(fetchTeamPerformance(id))
        }
    }, [id, dispatch])

    const companyId = useAppSelector((state) =>
        typeof state.auth.user.companyId === 'string'
            ? state.auth.user.companyId
            : undefined,
    )
    const userId = useAppSelector((state) => state.auth.user.userId)

    const refreshTeamMembers = async () => {
        await syncAfterTeamMemberChange(dispatch, () => store.getState(), {
            teamId: id,
            salesCompanyId: data?.sales_company_id,
            userId,
            companyId,
        })
    }

    const fetchTeamData = () => refreshTeamMembers()

    const teamMembers = useMemo(() => {
        if (!data) return []
        return data.members.map(member => {
            const teamSessions = member.performance_by_mode.reduce((acc, mode) => acc + mode.session_count, 0)
            return {
                id: member.user_id,
                name: `${member.user.first_name} ${member.user.last_name}`,
                email: member.user.email,
                score: member.overall_average_score || 0,
                sessions: teamSessions,
                img: `/img/avatars/thumb-${Math.floor(Math.random() * 5) + 1}.jpg`, // Random placeholder avatar
                performance_by_mode: member.performance_by_mode
            }
        })
    }, [data])

    const teamAvgScore = data?.team_average_score || 0
    const teamName = data?.name || 'Team'

    // Pagination handlers
    const handlePaginationChange = (page: number) => {
        setCurrentPage(page)
    }

    const handleSelectChange = (value: number) => {
        setPageSize(value)
        setCurrentPage(1)
    }

    const sortedMembers = useMemo(() => {
        if (!sortConfig.key || !sortConfig.order) return teamMembers
        return [...teamMembers].sort((a, b) => {
            const aVal = (a as Record<string, unknown>)[sortConfig.key]
            const bVal = (b as Record<string, unknown>)[sortConfig.key]
            if (typeof aVal === 'number' && typeof bVal === 'number') {
                return sortConfig.order === 'asc' ? aVal - bVal : bVal - aVal
            }
            const aStr = String(aVal ?? '')
            const bStr = String(bVal ?? '')
            return sortConfig.order === 'asc'
                ? aStr.localeCompare(bStr)
                : bStr.localeCompare(aStr)
        })
    }, [teamMembers, sortConfig])

    // Calculate paginated data
    const startIndex = (currentPage - 1) * pageSize
    const endIndex = startIndex + pageSize
    const paginatedMembers = sortedMembers.slice(startIndex, endIndex)

    const handleBack = () => {
        navigate(
            data?.sales_division_id
                ? `/sales-division/${data.sales_division_id}`
                : '/sales-division',
        )
    }

    const openDialog = () => {
        setDialogOpen(true)
    }

    const onDialogClose = () => {
        setDialogOpen(false)
    }

    const handleUpdateTeamMembers = (members: Member[]) => {
        // This would typically involve an API call to add members to the team
        // After successful API call, we should refresh the team data
        fetchTeamData()
    }

    const handleRemoveMember = async (memberId: string) => {
        if (!id || removingMemberId) return
        setRemovingMemberId(memberId)
        try {
            await apiDeleteTeamMember(memberId, id)
            // Drop the row immediately; sync other slices in the background.
            dispatch(
                removeTeamMemberLocally({ teamId: id, userId: memberId }),
            )
            setRemovingMemberId(null)
            toast.push(
                <Notification title="Success" type="success">
                    Member removed from team successfully
                </Notification>
            )
            // Don't refetch this team list — optimistic update is source of truth.
            void syncAfterTeamMemberChange(dispatch, () => store.getState(), {
                salesCompanyId: data?.sales_company_id,
                userId,
                companyId,
            })
        } catch (error) {
            console.error('Failed to remove member:', error)
            toast.push(
                <Notification title="Error" type="danger">
                    Failed to remove member from team
                </Notification>
            )
            setRemovingMemberId(null)
        }
    }

    const handleRowClick = (member: TeamMember) => {
        setSelectedMember(member)
        setMemberDrawerOpen(true)
    }

    const handleMemberDrawerClose = () => {
        setMemberDrawerOpen(false)
        setSelectedMember(null)
    }

    return (
        <div className="min-h-full">
            <Container className="pb-6">
                {/* Header Section */}
                <div className="mb-6">
                    <Button
                        variant="plain"
                        size="sm"
                        icon={<HiArrowLeft />}
                        onClick={handleBack}
                        className="text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white"
                    >
                        Back to Division
                    </Button>
                </div>

                <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between mb-6">
                    <h1 className="min-w-0 break-words text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white">
                        {teamName}
                    </h1>
                    <Button
                        variant="solid"
                        size="sm"
                        icon={<TbUserPlus />}
                        className="bg-primary hover:bg-primary-deep text-neutral border-none whitespace-nowrap rounded-md"
                        onClick={openDialog}
                    >
                        Add Team Members
                    </Button>
                </div>

                {/* Team Performance Section */}
                <Card
                    className={`${SURFACE_CARD_CLASSNAME} hover:shadow-md transition-shadow duration-300 mb-6`}
                    data-tour-id="team-performance"
                >
                    <div className="p-2">
                        <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-1">
                            Team Performance
                        </h2>
                        <div className="mb-3">
                            <div className="flex items-center justify-between mb-2">
                                <span className="text-sm text-gray-600 dark:text-gray-400">
                                    Team Average Score
                                </span>
                                <span className="text-base font-bold text-gray-900 dark:text-white">
                                    {teamAvgScore}/100
                                </span>
                            </div>
                            <Progress
                                customColorClass="bg-primary"
                                percent={teamAvgScore}
                                showInfo={false}
                            />
                        </div>
                    </div>
                </Card>

                {/* Performance Analytics Chart */}
                <div className="mb-6">
                    <PerformanceChart teamId={id || ''} />
                </div>

                {/* Team Members Section */}
                <Card className={`${SURFACE_CARD_CLASSNAME} hover:shadow-md transition-shadow duration-300`}>
                    <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-full bg-gray-100 dark:bg-gray-800 flex items-center justify-center">
                                <TbUsers className="text-xl text-gray-700 dark:text-gray-300" />
                            </div>
                            <h2 className="text-xl font-bold text-gray-900 dark:text-white">
                                Team Members ({teamMembers.length})
                            </h2>
                        </div>
                    </div>
                    {isLoading ? (
                        <div className="flex justify-center py-10">
                            <Spinner size={30} />
                        </div>
                    ) : (
                        <TeamMembersTable 
                            members={paginatedMembers}
                            onRemoveMember={handleRemoveMember}
                            removingMemberId={removingMemberId}
                            onRowClick={handleRowClick}
                            pagingData={{
                                total: teamMembers.length,
                                pageIndex: currentPage,
                                pageSize: pageSize,
                            }}
                            onPaginationChange={handlePaginationChange}
                            onSelectChange={handleSelectChange}
                            onSort={({ key, order }) => {
                                setSortConfig({ key: String(key), order })
                                setCurrentPage(1)
                            }}
                        />
                    )}
                </Card>

                {/* Scenarios Section */}
                <TeamScenariosSection teamId={id || ''} teamMembers={teamMembers} />
            </Container>

            {/* Add Team Member Dialog */}
            <Dialog
                isOpen={dialogOpen}
                onClose={onDialogClose}
                onRequestClose={onDialogClose}
                contentClassName="!bg-white dark:!bg-gray-900/60 !border-gray-200 dark:!border-white/10"
            >
                <AddTeamMemberContent
                    salesCompanyId={data?.sales_company_id || ''}
                    companyTeamId={id || ''}
                    onUpdate={fetchTeamData}
                    onClose={onDialogClose}
                />
            </Dialog>

            {/* Member Detail Drawer */}
            <MemberDetailDrawer
                isOpen={memberDrawerOpen}
                onClose={handleMemberDrawerClose}
                member={selectedMember}
                teamId={id || ''}
            />
        </div>
    )
}

export default TeamDetail
